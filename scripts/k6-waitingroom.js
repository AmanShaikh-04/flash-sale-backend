import http from 'k6/http';
import exec from 'k6/execution';
import { sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const TOTAL = Number(__ENV.TOTAL || 1000);
const VUS = Number(__ENV.VUS || 200);
const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const RUN = __ENV.RUN || String(Date.now());
const POLL_SEC = Number(__ENV.POLL_SEC || 0.5);

export const options = {
  scenarios: {
    buy: { executor: 'shared-iterations', vus: VUS, iterations: TOTAL, maxDuration: '30m' },
  },
  // These (always-true) thresholds only make k6 print a separate count per call type.
  thresholds: {
    'http_reqs{name:join}': ['count>=0'],
    'http_reqs{name:status}': ['count>=0'],
    'http_reqs{name:buy}': ['count>=0'],
  },
};

// 402, 409 and 410 are expected answers. A 403 (not admitted) is a real failure.
http.setResponseCallback(http.expectedStatuses(200, 402, 409, 410));

const confirmed = new Counter('r_confirmed');
const soldOut = new Counter('r_sold_out');
const payFailed = new Counter('r_payment_failed');
const already = new Counter('r_already');
const gaveUp = new Counter('r_gave_up');
const waitMs = new Trend('wait_ms', true);

const headers = { 'Content-Type': 'application/json' };

function buy(userId, key, ticket) {
  const res = http.post(
    `${BASE}/buy`,
    JSON.stringify({ userId, idempotencyKey: key, token: ticket }),
    { headers, tags: { name: 'buy' } },
  );
  let status = 'unknown';
  try { status = res.json('status'); } catch (e) {}
  if (status === 'confirmed') confirmed.add(1);
  else if (status === 'sold_out') soldOut.add(1);
  else if (status === 'payment_failed') payFailed.add(1);
  else if (status === 'already') already.add(1);
}

export default function () {
  const i = exec.scenario.iterationInTest;

  // 1. Take a ticket.
  const j = http.post(`${BASE}/queue/join`, null, { tags: { name: 'join' } });
  if (j.status !== 200) return;
  const ticket = j.json('token');

  // 2. Poll until admitted (gives up after about 5 minutes).
  const t0 = Date.now();
  let admitted = false;
  for (let p = 0; p < 600 && !admitted; p++) {
    const s = http.get(`${BASE}/queue/status?token=${ticket}`, { tags: { name: 'status' } });
    admitted = s.status === 200 && s.json('admitted') === true;
    if (!admitted) sleep(POLL_SEC);
  }
  waitMs.add(Date.now() - t0);
  if (!admitted) { gaveUp.add(1); return; }

  // 3. Buy. Every 10th user retries with the SAME key to test idempotency.
  const key = `r${RUN}-${i}`;
  buy(`user${i}`, key, ticket);
  if (i % 10 === 0) buy(`user${i}`, key, ticket);
}