import dns from "dns";
import net from "net";

export class SsrfBlockedError extends Error {
    public readonly code = "ERR_SSRF_BLOCKED";

    constructor(message: string) {
        super(message);
        this.name = "SsrfBlockedError";
    }
}

function isPrivateIPv4(ip: string): boolean {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) {
        return false;
    }
    const [a, b, c] = parts;
    if (a === 0) return true; // 0.0.0.0/8 ("this" network)
    if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
    if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
    if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
    if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
    if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
    if (a >= 224) return true; // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
    return false;
}

function expandIPv6(ip: string): number[] | null {
    // Handle embedded IPv4 suffix like ::ffff:127.0.0.1
    let normalized = ip.toLowerCase();
    const lastColon = normalized.lastIndexOf(":");
    if (normalized.includes(".") && lastColon !== -1) {
        const ipv4Part = normalized.slice(lastColon + 1);
        const octets = ipv4Part.split(".").map(Number);
        if (octets.length !== 4 || octets.some(n => Number.isNaN(n) || n < 0 || n > 255)) {
            return null;
        }
        const high = ((octets[0] << 8) | octets[1]).toString(16);
        const low = ((octets[2] << 8) | octets[3]).toString(16);
        normalized = `${normalized.slice(0, lastColon)}:${high}:${low}`;
    }

    const halves = normalized.split("::");
    if (halves.length > 2) return null;

    const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;

    const full = [...left, ...Array<string>(missing).fill("0"), ...right];
    const groups = full.map(g => Number.parseInt(g, 16));
    if (groups.length !== 8 || groups.some(n => Number.isNaN(n) || n < 0 || n > 0xffff)) {
        return null;
    }
    return groups;
}

function isPrivateIPv6(ip: string): boolean {
    const groups = expandIPv6(ip);
    if (!groups) return false;

    const allZeroExceptLast =
        groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 &&
        groups[4] === 0 && groups[5] === 0 && groups[6] === 0;
    if (allZeroExceptLast && (groups[7] === 0 || groups[7] === 1)) {
        return true; // :: (unspecified) and ::1 (loopback)
    }

    // IPv4-mapped IPv6 (::ffff:0:0/96)
    const isIpv4Mapped =
        groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 &&
        groups[4] === 0 && groups[5] === 0xffff;
    if (isIpv4Mapped) {
        const ipv4 = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
        return isPrivateIPv4(ipv4);
    }

    // NAT64 well-known prefix (64:ff9b::/96)
    const isNat64 =
        groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 &&
        groups[3] === 0 && groups[4] === 0 && groups[5] === 0;
    if (isNat64) {
        const ipv4 = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
        return isPrivateIPv4(ipv4);
    }

    // Discard-only (100::/64)
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
        return true;
    }

    // Documentation (2001:db8::/32)
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) {
        return true;
    }

    if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 (unique local)
    if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
    if ((groups[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 (deprecated site-local)
    if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)

    return false;
}

export function isPrivateIP(ip: string): boolean {
    let cleaned = ip.trim();
    if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
        cleaned = cleaned.slice(1, -1);
    }
    // Strip IPv6 zone identifier (e.g. fe80::1%en0)
    const zoneIndex = cleaned.indexOf("%");
    if (zoneIndex !== -1) {
        cleaned = cleaned.slice(0, zoneIndex);
    }
    const version = net.isIP(cleaned);
    if (version === 4) return isPrivateIPv4(cleaned);
    if (version === 6) return isPrivateIPv6(cleaned);
    return false;
}

export function assertPublicUrl(rawUrl: string | URL): void {
    const parsed = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new SsrfBlockedError(`Blocked request to unsupported protocol "${parsed.protocol}"`);
    }

    let hostname = parsed.hostname.toLowerCase();
    if (hostname.startsWith("[") && hostname.endsWith("]")) {
        hostname = hostname.slice(1, -1);
    }

    if (hostname === "localhost" || hostname.endsWith(".localhost")) {
        throw new SsrfBlockedError(`Blocked request to private hostname "${hostname}"`);
    }

    if (isPrivateIP(hostname)) {
        throw new SsrfBlockedError(`Blocked request to private/internal IP "${hostname}"`);
    }
}

type LookupCallback = (
    err: NodeJS.ErrnoException | null,
    address: string | dns.LookupAddress[],
    family?: number
) => void;

type DnsLookupFn = (
    hostname: string,
    options: dns.LookupOptions | number | LookupCallback,
    callback?: LookupCallback
) => void;

export function createSafeDnsLookup(
    baseLookup: DnsLookupFn = dns.lookup as unknown as DnsLookupFn,
    onBlock?: (err: SsrfBlockedError) => void
): DnsLookupFn {
    return (hostname, options, callback) => {
        const cb: LookupCallback = typeof options === "function" ? options : callback!;
        const opts = typeof options === "function" ? {} : options;

        baseLookup(hostname, opts, (err, address, family) => {
            if (err) {
                cb(err, address, family);
                return;
            }
            if (Array.isArray(address)) {
                for (const entry of address) {
                    if (isPrivateIP(entry.address)) {
                        const blocked = new SsrfBlockedError(`Blocked request to "${hostname}" resolved to private/internal IP "${entry.address}"`);
                        onBlock?.(blocked);
                        cb(blocked, []);
                        return;
                    }
                }
                cb(null, address);
                return;
            }
            if (isPrivateIP(address)) {
                const blocked = new SsrfBlockedError(`Blocked request to "${hostname}" resolved to private/internal IP "${address}"`);
                onBlock?.(blocked);
                cb(blocked, "", 0);
                return;
            }
            cb(null, address, family);
        });
    };
}

export function assertPublicDns(
    rawUrl: string | URL,
    baseLookup: DnsLookupFn = dns.lookup as unknown as DnsLookupFn,
    failOpenOnLookupError = false
): Promise<void> {
    const parsed = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
    let hostname = parsed.hostname;
    if (hostname.startsWith("[") && hostname.endsWith("]")) {
        hostname = hostname.slice(1, -1);
    }
    if (!hostname || net.isIP(hostname) !== 0) {
        return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
        baseLookup(hostname, { all: true }, (err, address) => {
            if (err) {
                if (err instanceof SsrfBlockedError) {
                    reject(err);
                    return;
                }
                if (failOpenOnLookupError) {
                    // Opt-in: the proxy resolves names we cannot (split-horizon / proxy-only networks).
                    resolve();
                    return;
                }
                // Fail closed: a name we cannot resolve locally might still resolve to an internal
                // address at the proxy, so we cannot prove it is public.
                reject(new SsrfBlockedError(`Blocked request to "${hostname}": could not verify it resolves to a public IP (${err.code ?? err.message})`));
                return;
            }
            if (Array.isArray(address)) {
                for (const entry of address) {
                    if (isPrivateIP(entry.address)) {
                        reject(new SsrfBlockedError(`Blocked request to "${hostname}" resolved to private/internal IP "${entry.address}"`));
                        return;
                    }
                }
                resolve();
                return;
            }
            if (isPrivateIP(address)) {
                reject(new SsrfBlockedError(`Blocked request to "${hostname}" resolved to private/internal IP "${address}"`));
                return;
            }
            resolve();
        });
    });
}
