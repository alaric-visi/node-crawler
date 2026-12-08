import http2 from "node:http2";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A tiny local HTTP/2 server for tests, so they do not depend on a public server being up.
// It needs a throw-away self-signed certificate, which is made with the `openssl` command-line tool
// (present on macOS and nearly every Linux system). Crawlers talking to it must set
// `rejectUnauthorized: false` and `blockPrivateIPs: false`.
//
// The URLs use the host name "localhost", not "127.0.0.1": http2-wrapper fails the HTTP/2 handshake
// when the host is a bare IP address ("The server aborted pending request").

function makeSelfSignedCert() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crawler-h2-"));
    const keyFile = path.join(dir, "key.pem");
    const certFile = path.join(dir, "cert.pem");
    try {
        execFileSync("openssl", [
            "req", "-x509", "-newkey", "rsa:2048", "-nodes",
            "-keyout", keyFile, "-out", certFile,
            "-subj", "/CN=localhost", "-days", "2",
        ], { stdio: "ignore" });
        return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
    } catch (error) {
        throw new Error(`The HTTP/2 tests need the "openssl" command to make a test certificate: ${error.message}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * Routes: /status/200 (empty HTML 200), /html (a small HTML page), /delay/<seconds> (answers late).
 * `requests` records the HTTP version each request arrived with, e.g. "2.0".
 */
export async function startHttp2Server() {
    const { key, cert } = makeSelfSignedCert();
    const requests = [];
    const sessions = new Set();
    const timers = new Set();

    const server = http2.createSecureServer({ key, cert, allowHTTP1: true }, (req, res) => {
        requests.push({ url: req.url, httpVersion: req.httpVersion });
        const headers = { "content-type": "text/html; charset=utf-8" };

        if (req.url === "/status/200") {
            res.writeHead(200, headers);
            res.end();
        } else if (req.url === "/html") {
            res.writeHead(200, headers);
            res.end("<!doctype html><html><head><title>Local</title></head><body><h1>Hello over HTTP/2</h1></body></html>");
        } else if (req.url.startsWith("/delay/")) {
            const seconds = Number(req.url.split("/")[2]) || 0;
            const timer = setTimeout(() => {
                timers.delete(timer);
                if (res.destroyed || res.writableEnded) return;
                res.writeHead(200, headers);
                res.end("late");
            }, seconds * 1000);
            timers.add(timer);
        } else {
            res.writeHead(404, headers);
            res.end();
        }
    });
    server.on("session", session => {
        sessions.add(session);
        session.on("close", () => sessions.delete(session));
    });

    await new Promise(resolve => server.listen(0, "localhost", resolve));
    const { port } = server.address();

    return {
        port,
        url: path => `https://localhost:${port}${path}`,
        requests,
        async close() {
            for (const timer of timers) clearTimeout(timer);
            for (const session of sessions) session.destroy();
            await new Promise(resolve => server.close(resolve));
        },
    };
}
