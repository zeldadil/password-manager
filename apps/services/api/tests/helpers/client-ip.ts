/** @fileoverview Distinct synthetic client addresses for `server.inject`
 * (t_527182b2).
 *
 * POST /auth/register is limited per client IP (20 per minute, same mechanism
 * as prelogin). Suites that register many accounts on one server would all
 * come from the default inject address (127.0.0.1) and hit the limit, so the
 * shared registration helpers give each request its own address.
 *
 * AR-4: documentation ranges only (RFC 5737 TEST-NET-1/2/3), 762 addresses,
 * then the sequence wraps (each address is then reused at most once every 762
 * requests, far below the limit).
 */

const TEST_NETS = ['192.0.2.', '198.51.100.', '203.0.113.'] as const;
const HOSTS_PER_NET = 254;

let seq = 0;

/** Next synthetic client address (RFC 5737), never the same twice in a row. */
export function nextClientIp(): string {
  const n = seq % (TEST_NETS.length * HOSTS_PER_NET);
  seq += 1;
  return `${TEST_NETS[Math.floor(n / HOSTS_PER_NET)]}${(n % HOSTS_PER_NET) + 1}`;
}
