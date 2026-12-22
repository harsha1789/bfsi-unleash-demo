// Meridian Bank BFSI demo. Zero dependencies: `node server.mjs`, then open http://localhost:4330
//
// - Asks Unleash's Frontend API which features each of 6 regional banking apps gets
//   (context: country, tier, userId) and shows them side by side (index.html).
// - /control is a remote control for presenters (control.html).
// - /api/* is one JSON API used by both pages AND by agents (AgentMesh, Copilot, MCP clients).
//   It is described by /openapi.json, so an agent platform can import it as a connector.
// - If Unleash is unreachable, the apps keep serving the last known flags.
//
// Environment:
//   UNLEASH_URL            default http://localhost:4242
//   UNLEASH_TOKEN          frontend token (default: contents of .demo-token, written by seed.py)
//   UNLEASH_ADMIN_USER / UNLEASH_ADMIN_PASSWORD   default admin / unleash4all
//   PORT                   default 4330
//   DEMO_API_KEY           if set, every write (POST/PUT) needs header `x-api-key: <key>`
//                          or `Authorization: Bearer <key>`. Set it before exposing the demo publicly.
//   PUBLIC_URL             the URL agents will use (for example a tunnel URL); used in /openapi.json
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const UNLEASH_URL = process.env.UNLEASH_URL ?? 'http://localhost:4242';
const TOKEN = process.env.UNLEASH_TOKEN ?? readFileSync(join(here, '.demo-token'), 'utf8').trim();
const PORT = Number(process.env.PORT ?? 4330);
const ADMIN_USER = process.env.UNLEASH_ADMIN_USER ?? 'admin';
const ADMIN_PASSWORD = process.env.UNLEASH_ADMIN_PASSWORD ?? 'unleash4all';
const API_KEY = process.env.DEMO_API_KEY ?? '';
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;

// ---- What the demo knows about each flag (shared with the remote control and agents) ----------
// kind: regions = on/off + per-region give/block; rollout = % slider; limits = per-region values;
//       variant = A/B test (read-only summary)
const FLAG_INFO = {
    'bank.ops.maintenance-banner': { title: 'Maintenance banner', kind: 'regions', about: 'Planned-maintenance notice in the banking apps.' },
    'bank.payments.instant-pay': { title: 'Instant payments', kind: 'regions', about: 'Kill switch: turn off instant payments if the payment gateway degrades.' },
    'bank.lending.preapproved-loan': { title: 'Pre-approved loans', kind: 'regions', about: 'Released region by region: UK and India first.' },
    'bank.risk.ai-fraud-model-v2': { title: 'AI fraud model v2', kind: 'rollout', about: 'New AI fraud scoring, rolled out to a share of customers. Roll back to 0% instantly.' },
    'bank.risk.transfer-limits': { title: 'Daily transfer limits', kind: 'limits', about: 'Per-region limit served as a flag payload. Change a limit without a release.' },
    'bank.onboarding.video-kyc': { title: 'Video KYC', kind: 'regions', about: 'Digital onboarding, piloting in India first.' },
    'bank.insurance.travel-cover': { title: 'Travel insurance offer', kind: 'regions', about: 'Insurance cross-sell for premium customers only (segment).' },
    'bank.cards.virtual-card-design': { title: 'Virtual card A/B test', kind: 'variant', about: 'Half of customers see the Classic card, half the Metal card.' },
    'bank.legacy.netbanking-v1': { title: 'Legacy netbanking v1', kind: 'regions', about: 'Marked stale in ConfigZERO: clean-up candidate.' },
};
const FLAGS = Object.keys(FLAG_INFO);
const FRAUD = 'bank.risk.ai-fraud-model-v2';
const LIMITS = 'bank.risk.transfer-limits';
const DEFAULT_LIMITS = { GB: 10000, US: 15000, ZA: 25000, IN: 100000, AE: 50000, SG: 20000 };

const REGIONS = [
    { country: 'GB', name: 'United Kingdom', currency: 'GBP', symbol: '£', rail: 'Faster Payments', tier: 'premium', balance: 12480 },
    { country: 'US', name: 'United States', currency: 'USD', symbol: '$', rail: 'RTP', tier: 'standard', balance: 8320 },
    { country: 'ZA', name: 'South Africa', currency: 'ZAR', symbol: 'R', rail: 'PayShap', tier: 'standard', balance: 48200 },
    { country: 'IN', name: 'India', currency: 'INR', symbol: '₹', rail: 'UPI', tier: 'premium', balance: 312000 },
    { country: 'AE', name: 'United Arab Emirates', currency: 'AED', symbol: 'AED ', rail: 'Aani', tier: 'premium', balance: 41750 },
    { country: 'SG', name: 'Singapore', currency: 'SGD', symbol: 'S$', rail: 'PayNow', tier: 'standard', balance: 15900 },
];
const COUNTRIES = REGIONS.map((r) => r.country);
const COHORT = 10; // customers per region used to show the AI fraud model rollout
const customer = (country, i) => `cust-${country.toLowerCase()}-${String(i).padStart(2, '0')}`;

// ---- Live view: Frontend API ---------------------------------------------------------------
const lastKnown = new Map();
let lastSuccess = null;
let cached = null; // { at, promise }: one Unleash round per ~700ms however many viewers poll

async function evaluate(region, userId) {
    const q = new URLSearchParams({ appName: 'meridian-bank', userId, country: region.country, tier: region.tier });
    const res = await fetch(`${UNLEASH_URL}/api/frontend?${q}`, { headers: { Authorization: TOKEN }, signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { toggles } = await res.json();
    return Object.fromEntries(toggles.filter((t) => FLAGS.includes(t.name)).map((t) => [t.name, t.variant?.enabled ? t.variant : true]));
}

function describe(region, flags, onV2) {
    let limits = null;
    try { limits = JSON.parse(flags[LIMITS]?.payload?.value ?? 'null'); } catch {}
    return {
        maintenanceBanner: Boolean(flags['bank.ops.maintenance-banner']),
        instantPay: Boolean(flags['bank.payments.instant-pay']),
        preapprovedLoan: Boolean(flags['bank.lending.preapproved-loan']),
        videoKyc: Boolean(flags['bank.onboarding.video-kyc']),
        travelCover: Boolean(flags['bank.insurance.travel-cover']),
        cardDesign: flags['bank.cards.virtual-card-design']?.payload?.value ?? 'Classic',
        dailyTransferLimit: limits?.[region.country] ?? null,
        aiFraudModelV2: { customers: COHORT, onV2 },
        legacyNetbankingV1: Boolean(flags['bank.legacy.netbanking-v1']),
    };
}

async function regionState(region) {
    const users = Array.from({ length: COHORT }, (_, i) => customer(region.country, i + 1));
    try {
        const results = await Promise.all(users.map((u) => evaluate(region, u)));
        const flags = results[0];
        const onV2 = results.filter((f) => f[FRAUD]).length;
        lastKnown.set(region.country, { flags, onV2 });
        return { ok: true, flags, onV2 };
    } catch {
        return { ok: false, ...(lastKnown.get(region.country) ?? { flags: {}, onV2: 0 }) };
    }
}

async function computeSnapshot() {
    const states = await Promise.all(REGIONS.map(regionState));
    const connected = states.every((s) => s.ok);
    if (connected) lastSuccess = new Date().toISOString();
    const regions = REGIONS.map((r, i) => ({
        ...r,
        customer: { userId: customer(r.country, 1), tier: r.tier },
        features: describe(r, states[i].flags, states[i].onV2),
        flags: states[i].flags,
    }));
    return { connected, lastSuccess, regions };
}

function snapshot() {
    if (!cached || Date.now() - cached.at > 700) cached = { at: Date.now(), promise: computeSnapshot() };
    return cached.promise;
}

// ---- Changes: admin API, logged in as admin --------------------------------------------------
// Blocking a region adds it to a "country NOT_IN" rule on each production strategy of the flag.
// Giving a region the flag adds it to an extra strategy, "country IN", titled GRANT_TITLE.
const GRANT_TITLE = 'Given by remote control';
let adminCookie = null;

function login() {
    adminCookie ??= fetch(`${UNLEASH_URL}/auth/simple/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
    }).then((res) => {
        if (!res.ok) throw new Error(`Unleash login failed: HTTP ${res.status}`);
        return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    });
    return adminCookie.catch((error) => { adminCookie = null; throw error; });
}

async function unleash(path, options = {}, retry = true) {
    const cookie = await login();
    const res = await fetch(`${UNLEASH_URL}${path}`, { ...options, headers: { 'content-type': 'application/json', cookie } });
    if (res.status === 401 && retry) { adminCookie = null; return unleash(path, options, false); }
    if (!res.ok) throw new Error(`Unleash said HTTP ${res.status} for ${path}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
}
const feature = (path, options) => unleash(`/api/admin/projects/default/features/${path}`, options);

async function production(flag) {
    const f = await feature(flag);
    const env = f.environments.find((e) => e.name === 'production');
    const grant = env.strategies.find((s) => s.title === GRANT_TITLE);
    return { enabled: env.enabled, stale: f.stale, grant, rules: env.strategies.filter((s) => s !== grant) };
}

const isBlockRule = (c) => c.contextName === 'country' && c.operator === 'NOT_IN';
const isGrantRule = (c) => c.contextName === 'country' && c.operator === 'IN';
const grantedIn = (grant) => grant?.constraints.find(isGrantRule)?.values ?? [];
const strategyPath = (flag, id = '') => `${flag}/environments/production/strategies${id ? `/${id}` : ''}`;

function saveStrategy(flag, s, constraints = s.constraints) {
    return feature(strategyPath(flag, s.id), {
        method: 'PUT',
        body: JSON.stringify({ name: s.name, title: s.title, disabled: s.disabled, parameters: s.parameters, segments: s.segments, variants: s.variants, constraints }),
    });
}

async function flagState(name) {
    const env = await production(name);
    const blocked = new Set(env.rules.flatMap((s) => s.constraints.filter(isBlockRule).flatMap((c) => c.values)));
    const rollout = env.rules.find((s) => s.name === 'flexibleRollout' && !s.variants?.length)?.parameters?.rollout;
    const state = {
        name, ...FLAG_INFO[name], on: env.enabled, stale: Boolean(env.stale),
        blocked: [...blocked], given: grantedIn(env.grant), rollout: rollout === undefined ? null : Number(rollout),
    };
    if (name === LIMITS) state.limits = await getLimits(env);
    return state;
}

async function setSwitch(flag, on) {
    await feature(`${flag}/environments/production/${on ? 'on' : 'off'}`, { method: 'POST' });
}

async function setRollout(flag, percent) {
    const env = await production(flag);
    const targets = env.rules.filter((r) => r.name === 'flexibleRollout' && !r.variants?.length);
    if (!targets.length) throw httpError(400, `${flag} has no gradual rollout to change`);
    for (const s of targets) await saveStrategy(flag, { ...s, parameters: { ...s.parameters, rollout: String(percent) } });
}

// access is 'give', 'block' or 'normal' (back to whatever the flag's own rules say).
async function setAccess(flag, country, access) {
    const env = await production(flag);
    for (const s of env.rules) {
        const rule = s.constraints.find(isBlockRule);
        const current = rule?.values ?? [];
        const values = access === 'block' ? [...new Set([...current, country])] : current.filter((v) => v !== country);
        if (values.length === current.length) continue;
        const others = s.constraints.filter((c) => c !== rule);
        await saveStrategy(flag, s, values.length ? [...others, { contextName: 'country', operator: 'NOT_IN', values, caseInsensitive: false, inverted: false }] : others);
    }
    const current = grantedIn(env.grant);
    const values = access === 'give' ? [...new Set([...current, country])] : current.filter((v) => v !== country);
    const constraints = [{ contextName: 'country', operator: 'IN', values, caseInsensitive: false, inverted: false }];
    if (!env.grant && values.length) {
        await feature(strategyPath(flag), { method: 'POST', body: JSON.stringify({ name: 'default', title: GRANT_TITLE, constraints }) });
    } else if (env.grant && !values.length) {
        await feature(strategyPath(flag, env.grant.id), { method: 'DELETE' });
    } else if (env.grant && values.length !== current.length) {
        await saveStrategy(flag, env.grant, constraints);
    }
}

async function getLimits(env) {
    env ??= await production(LIMITS);
    const s = env.rules.find((r) => r.variants?.length);
    return JSON.parse(s.variants[0].payload.value);
}

async function setLimit(country, dailyLimit) {
    const env = await production(LIMITS);
    const s = env.rules.find((r) => r.variants?.length);
    const limits = { ...JSON.parse(s.variants[0].payload.value), [country]: dailyLimit };
    const variants = s.variants.map((v, i) => (i === 0 ? { ...v, payload: { type: 'json', value: JSON.stringify(limits) } } : v));
    await saveStrategy(LIMITS, { ...s, variants });
    return limits;
}

// Back to the seeded starting point, for rehearsals (or an agent's "reset the demo").
async function resetDemo() {
    for (const flag of FLAGS) {
        const env = await production(flag);
        if (env.grant) await feature(strategyPath(flag, env.grant.id), { method: 'DELETE' });
        for (const s of env.rules) {
            if (s.constraints.some(isBlockRule)) await saveStrategy(flag, s, s.constraints.filter((c) => !isBlockRule(c)));
        }
        await setSwitch(flag, flag !== 'bank.ops.maintenance-banner');
    }
    await setRollout(FRAUD, 10);
    const env = await production(LIMITS);
    const s = env.rules.find((r) => r.variants?.length);
    await saveStrategy(LIMITS, { ...s, variants: s.variants.map((v, i) => (i === 0 ? { ...v, payload: { type: 'json', value: JSON.stringify(DEFAULT_LIMITS) } } : v)) });
}

async function audit(limit) {
    const data = await unleash(`/api/admin/search/events?limit=200`);
    return (data.events ?? [])
        .filter((e) => e.featureName?.startsWith('bank.'))
        .slice(0, limit)
        .map((e) => ({
            at: e.createdAt, by: e.createdBy, flag: e.featureName, environment: e.environment ?? null,
            what: e.label ?? e.type, summary: (e.summary ?? '').replace(/\*\*/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
        }));
}

// ---- HTTP -------------------------------------------------------------------------------------
function httpError(status, message) { return Object.assign(new Error(message), { status }); }

async function readBody(req) {
    let body = '';
    for await (const chunk of req) body += chunk;
    try { return JSON.parse(body || '{}'); } catch { throw httpError(400, 'Body must be JSON'); }
}

const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
    'access-control-allow-headers': 'content-type, x-api-key, authorization',
};

function send(res, status, body, type = 'application/json') {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...CORS });
    res.end(type === 'application/json' ? JSON.stringify(body, null, 2) : body);
}

function sendFile(res, file, type = 'text/html; charset=utf-8') {
    send(res, 200, readFileSync(join(here, file)), type);
}

function authorized(req) {
    if (!API_KEY) return true;
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    return req.headers['x-api-key'] === API_KEY || bearer === API_KEY;
}

function needFlag(name, kinds) {
    if (!FLAGS.includes(name)) throw httpError(404, `Unknown flag ${name}. Known flags: ${FLAGS.join(', ')}`);
    if (kinds && !kinds.includes(FLAG_INFO[name].kind)) throw httpError(400, `${name} does not support this change`);
}
function needCountry(country) {
    if (!COUNTRIES.includes(country)) throw httpError(400, `Unknown region ${country}. Use one of ${COUNTRIES.join(', ')}`);
}

async function route(req, res, url) {
    const path = url.pathname;
    const m = path.match(/^\/api\/flags\/([^/]+)(?:\/(switch|rollout|access))?$/);
    const write = req.method === 'POST' || req.method === 'PUT';
    if (path.startsWith('/api/') && write && !authorized(req)) throw httpError(401, 'Missing or wrong API key (x-api-key header)');

    if (req.method === 'GET' && path === '/healthz') return send(res, 200, { ok: true, unleash: (await snapshot()).connected });
    if (req.method === 'GET' && path === '/openapi.json') {
        const spec = readFileSync(join(here, 'openapi.json'), 'utf8').replace('__PUBLIC_URL__', PUBLIC_URL);
        return send(res, 200, JSON.parse(spec));
    }
    if (req.method === 'GET' && path === '/api/regions') return send(res, 200, await snapshot());
    if (req.method === 'GET' && path === '/api/flags') return send(res, 200, { flags: await Promise.all(FLAGS.map(flagState)) });
    if (req.method === 'GET' && path === '/api/limits') return send(res, 200, { limits: await getLimits() });
    if (req.method === 'GET' && path === '/api/audit') return send(res, 200, { events: await audit(Math.min(Number(url.searchParams.get('limit') ?? 20), 100)) });
    if (req.method === 'POST' && path === '/api/reset') { await resetDemo(); return send(res, 200, { ok: true }); }

    const lm = path.match(/^\/api\/limits\/([A-Z]{2})$/);
    if (req.method === 'PUT' && lm) {
        needCountry(lm[1]);
        const { dailyLimit } = await readBody(req);
        if (!(Number.isFinite(dailyLimit) && dailyLimit > 0)) throw httpError(400, 'dailyLimit must be a positive number');
        return send(res, 200, { ok: true, limits: await setLimit(lm[1], Math.round(dailyLimit)) });
    }
    if (m && req.method === 'GET' && !m[2]) { needFlag(m[1]); return send(res, 200, await flagState(m[1])); }
    if (m && req.method === 'POST' && m[2]) {
        const [, name, action] = m;
        const body = await readBody(req);
        if (action === 'switch') {
            needFlag(name);
            if (typeof body.on !== 'boolean') throw httpError(400, 'Body needs {"on": true|false}');
            await setSwitch(name, body.on);
        } else if (action === 'rollout') {
            needFlag(name, ['rollout']);
            if (!(body.percent >= 0 && body.percent <= 100)) throw httpError(400, 'Body needs {"percent": 0-100}');
            await setRollout(name, Math.round(body.percent));
        } else {
            needFlag(name, ['regions']);
            needCountry(body.country);
            if (!['give', 'block', 'normal'].includes(body.access)) throw httpError(400, 'access must be give, block or normal');
            await setAccess(name, body.country, body.access);
        }
        return send(res, 200, { ok: true, flag: await flagState(name) });
    }
    if (path.startsWith('/api/')) throw httpError(404, 'No such endpoint. See /openapi.json');

    if (path === '/control') return sendFile(res, 'control.html');
    if (path === '/' || path === '/index.html') return sendFile(res, 'index.html');
    if (path === '/agentmesh' || path === '/agentmesh/') return sendFile(res, 'agentmesh/README.md', 'text/markdown; charset=utf-8');
    if (path.startsWith('/agentmesh/') && /^[\w.-]+$/.test(path.slice(11)) && existsSync(join(here, 'agentmesh', path.slice(11)))) {
        return sendFile(res, join('agentmesh', path.slice(11)), path.endsWith('.json') ? 'application/json' : 'text/markdown; charset=utf-8');
    }
    return send(res, 404, 'Not found', 'text/plain');
}

createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain');
    const url = new URL(req.url, 'http://local');
    try {
        await route(req, res, url);
    } catch (error) {
        send(res, error.status ?? 502, { error: error.message });
    }
}).listen(PORT, () => console.log(`ConfigZERO demo (Meridian Bank) on http://localhost:${PORT} (Unleash: ${UNLEASH_URL}${API_KEY ? ', API key required for writes' : ''})`));
