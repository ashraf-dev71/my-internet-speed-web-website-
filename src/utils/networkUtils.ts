import { UserNetworkInfo, HostLookupResult } from '../types';

/**
 * The test always runs against Cloudflare's anycast speed endpoints,
 * which route to the nearest edge automatically. There is no server
 * picker because locations the test did not actually use must not be
 * advertised (older versions listed US/EU/Asia servers cosmetically).
 * The serving edge colo is reported from cdn-cgi/trace at test time.
 */
export const TEST_SERVER = {
  id: 'cloudflare-anycast',
  name: 'Cloudflare Anycast (nearest edge)',
  location: 'Nearest Cloudflare edge',
  country: 'Global',
  flag: '🌐',
  host: 'speed.cloudflare.com',
};

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

export async function fetchUserNetworkInfo(): Promise<UserNetworkInfo> {
  // Try ipwho.is first (free, CORS enabled, no API key needed, high reliability)
  try {
    const res = await fetch('https://ipwho.is/', { signal: timeoutSignal(5000) });
    if (res.ok) {
      const data = await res.json();
      if (data.success !== false && data.ip) {
        return {
          ip: data.ip || 'Unknown IP',
          isp: data.connection?.isp || data.connection?.org || 'Unknown ISP',
          org: data.connection?.org || data.connection?.isp || '',
          as: data.connection?.asn ? `AS${data.connection.asn} (${data.connection.org || ''})` : '',
          city: data.city || 'Unknown',
          region: data.region || '',
          country: data.country || 'Unknown',
          countryCode: data.country_code || '',
          flag: data.flag?.emoji || '🌐',
          latitude: typeof data.latitude === 'number' ? data.latitude : 0,
          longitude: typeof data.longitude === 'number' ? data.longitude : 0,
          timezone: data.timezone?.id || Intl.DateTimeFormat().resolvedOptions().timeZone,
          postal: data.postal || ''
        };
      }
    }
  } catch {
    // try fallback
  }

  // Fallback 1: ipapi.co
  try {
    const res = await fetch('https://ipapi.co/json/', { credentials: 'omit', signal: timeoutSignal(4000) });
    if (res.ok) {
      const data = await res.json();
      if (data.ip) {
        return {
          ip: data.ip,
          isp: data.org || data.asn || 'Unknown ISP',
          org: data.org || '',
          as: data.asn || '',
          city: data.city || 'Unknown',
          region: data.region || '',
          country: data.country_name || 'Unknown',
          countryCode: data.country_code || '',
          flag: '🌐',
          latitude: Number(data.latitude) || 0,
          longitude: Number(data.longitude) || 0,
          timezone: data.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
          postal: data.postal || ''
        };
      }
    }
  } catch {
    // try fallback 2
  }

  // Fallback 2: ipify
  try {
    const res = await fetch('https://api.ipify.org?format=json', { signal: timeoutSignal(3000) });
    if (res.ok) {
      const data = await res.json();
      if (data.ip) {
        return {
          ip: data.ip,
          isp: 'Unknown ISP',
          org: '',
          as: '',
          city: 'Unknown',
          region: '',
          country: 'Unknown',
          countryCode: '',
          flag: '🌐',
          latitude: 0,
          longitude: 0,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          postal: ''
        };
      }
    }
  } catch {
    // Offline or blocked
  }

  // Default fallback: honest unknowns, never an invented IP/location
  // (this used to claim 127.0.0.1 in San Francisco).
  return {
    ip: 'Unknown',
    isp: 'Unknown ISP',
    org: '',
    as: '',
    city: 'Unknown',
    region: '',
    country: 'Unknown',
    countryCode: '',
    flag: '🌐',
    latitude: 0,
    longitude: 0,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    postal: ''
  };
}

const IPV4_RE = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
const IPV6_RE = /^(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?:(?::[0-9a-fA-F]{1,4}){1,6})|:(?:(?::[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(?::[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]+|::(?:ffff(?::0{1,4})?:)?(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)|(?:[0-9a-fA-F]{1,4}:){1,4}:(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?))$/;
export const isPrivateIp = (ip: string): boolean => {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) { const [a, b] = [+v4[1], +v4[2]];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127); }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fe80:') || l.startsWith('fc') || l.startsWith('fd');
};
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;

export async function lookupHost(input: string): Promise<HostLookupResult> {
  let cleaned = input.trim();
  cleaned = cleaned.replace(/^https?:\/\//i, '');
  cleaned = cleaned.replace(/\/.*$/, '');
  cleaned = cleaned.replace(/^[^@/]+@/, ''); // strip userinfo
  // Strip port only for domain/IPv4 — the old regex ate the last
  // hextet of IPv6 addresses (2001:db8::1 -> 2001:db8:).
  const bracketed = cleaned.match(/^\[(.+)\](?::\d+)?$/);
  if (bracketed) cleaned = bracketed[1];
  else if (!cleaned.includes('::') && (cleaned.match(/:/g) || []).length <= 1) {
    cleaned = cleaned.replace(/:\d+$/, '');
  }
  cleaned = cleaned.replace(/\.$/, '');

  const isIpv4 = IPV4_RE.test(cleaned);
  const isIpv6 = !isIpv4 && IPV6_RE.test(cleaned);
  if (!cleaned || (!isIpv4 && !isIpv6 && !DOMAIN_RE.test(cleaned))) {
    throw new Error('Please enter a valid domain or IP address.');
  }

  let resolvedIp = cleaned;
  const dnsRecords: string[] = [];

  if ((isIpv4 || isIpv6) && isPrivateIp(cleaned)) {
    throw new Error('That is a private/local IP address — it has no public location or ISP to look up.');
  }
  if (!isIpv4 && !isIpv6) {
    let dohStatus: number | null = null;
    for (const type of ['A', 'AAAA'] as const) {
      try {
        const dohRes = await fetch(
          `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(cleaned)}&type=${type}`,
          { headers: { Accept: 'application/dns-json' }, signal: timeoutSignal(4000) }
        );
        if (dohRes.ok) {
          const dohData = await dohRes.json();
          if (typeof dohData.Status === 'number') dohStatus = dohData.Status;
          const want = type === 'A' ? 1 : 28;
          const recs = (dohData.Answer || []).filter(
            (ans: { type: number; data: string }) => ans.type === want
          );
          if (recs.length > 0) {
            resolvedIp = recs[0].data;
            recs.forEach((ans: { data: string }) => dnsRecords.push(ans.data));
            break;
          }
        }
      } catch { /* try next record type */ }
    }
    if (dnsRecords.length === 0) {
      throw new Error(dohStatus === 3
        ? `Domain not found (NXDOMAIN): ${cleaned} does not exist.`
        : `Could not resolve ${cleaned} — no A/AAAA records found. Check the spelling.`);
    }
    if (isPrivateIp(resolvedIp)) {
      throw new Error(`${cleaned} resolves to a private/local IP (${resolvedIp}) — no public location to show.`);
    }
  }

  let geoData: any = null;
  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(resolvedIp)}`, {
      signal: timeoutSignal(6000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.success !== false) geoData = data;
    }
  } catch {
    // geo unavailable: fields below stay honest unknowns
  }

  // Response-time probe: only reported when the probe actually
  // succeeded (the old code timed its own failure and showed that).
  let pingMs: number | undefined;
  let httpsReachable = false;
  try {
    const hostForUrl = isIpv6 ? `[${cleaned}]` : cleaned;
    const start = performance.now();
    await fetch(`https://${hostForUrl}/favicon.ico?_cache=${Date.now()}`, {
      mode: 'no-cors',
      cache: 'no-store',
      signal: timeoutSignal(3000),
    });
    pingMs = Math.max(1, Math.round(performance.now() - start));
    httpsReachable = true;
  } catch {
    pingMs = undefined;
  }

  const lat = typeof geoData?.latitude === 'number' ? geoData.latitude : 0;
  const lng = typeof geoData?.longitude === 'number' ? geoData.longitude : 0;
  return {
    query: cleaned,
    resolvedIp: geoData?.ip || resolvedIp,
    ip: geoData?.ip || resolvedIp,
    isp: geoData?.connection?.isp || geoData?.connection?.org || 'Unknown ISP',
    org: geoData?.connection?.org || geoData?.connection?.isp || '',
    as: geoData?.connection?.asn
      ? `AS${geoData.connection.asn} ${geoData.connection.org || ''}`.trim()
      : '',
    city: geoData?.city || 'Unknown',
    region: geoData?.region || '',
    country: geoData?.country || 'Unknown',
    countryCode: geoData?.country_code || '',
    flag: geoData?.flag?.emoji || '🌐',
    latitude: lat,
    longitude: lng,
    timezone: geoData?.timezone?.id || 'Unknown',
    postal: geoData?.postal || '',
    dnsRecords,
    pingMs,
    protocol: httpsReachable ? 'HTTPS reachable (443)' : 'HTTPS not confirmed',
    isSecure: httpsReachable,
  };
}
