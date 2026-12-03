import { checkServerIdentity } from 'node:tls';

// pg lets URL ssl parameters replace an explicit ssl object. Remove them before
// constructing either runtime or migration clients so verification cannot regress.
export function databaseConfig(env = process.env) {
  if (!env.DATABASE_URL) return { connectionString: undefined, ssl: { rejectUnauthorized: true } };
  const url = new URL(env.DATABASE_URL);
  const host = (url.searchParams.get('host') || url.hostname).replace(/^\[|\]$/g, '');
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  for (const key of [...url.searchParams.keys()]) {
    if (/^(ssl|uselibpqcompat)/i.test(key)) url.searchParams.delete(key);
  }
  return {
    connectionString: url.href,
    ssl: env.NODE_ENV === 'development' && local ? false : {
      rejectUnauthorized: true,
      checkServerIdentity: (_servername, certificate) => checkServerIdentity(host, certificate),
      ...(env.DATABASE_CA_CERT ? { ca: env.DATABASE_CA_CERT } : {})
    }
  };
}
