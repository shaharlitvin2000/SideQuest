// After every functions deploy: is every HTTPS / callable function still publicly invocable (IAM allUsers -> Cloud Functions Invoker)?
//
//   node firebase/check-invoker.js            exit 1 if any function answers 403 (private: the app's calls to it fail)
//
// Why: firebase-tools grants allUsers the invoker role on a v1 HTTPS function only when it CREATES the function; an update keeps
// whatever policy is there. If that one step fails (or a function is deleted and re-created), the function stays private and every
// call returns 403 -- finishDigGame and memoryMove were caught like that. Fix a 403 in the Cloud console (the function -> Permissions ->
// Grant access -> allUsers, role Cloud Functions Invoker) or with gcloud, then run this again.
//
// It sends only a CORS preflight (OPTIONS, no body, no auth) to each function found in firebase/functions/index.js: no function code runs.
// A public callable answers 204; one blocked by IAM answers 403 from Google's front end before reaching the code.
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');

const PROJECT = 'flasharena-f35b1', REGION = 'us-central1', ORIGIN = 'https://' + PROJECT + '.web.app';
const src = fs.readFileSync(path.join(__dirname, 'functions', 'index.js'), 'utf8');
const names = [...src.matchAll(/^exports\.(\w+) = functions\.https\.(?:onCall|onRequest)\(/gm)].map((m) => m[1]);
// the room callables (roomFns) run in both regions: check each copy
[...src.matchAll(/^exports\.(\w+) = roomFns\.https\.(?:onCall|onRequest)\(/gm)].forEach((m) => names.push(m[1], 'europe-west1/' + m[1]));
if (!names.length) { console.error('no HTTPS functions found in firebase/functions/index.js'); process.exit(1); }

function probe(name) {
  const region = name.includes('/') ? name.split('/')[0] : REGION, fn = name.split('/').pop();
  return new Promise((resolve) => {
    const req = https.request({ method: 'OPTIONS', host: region + '-' + PROJECT + '.cloudfunctions.net', path: '/' + fn, timeout: 15000,
      headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } }, (res) => {
      res.resume(); resolve({ name, status: res.statusCode });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ name, status: 0, err: e.message }));
    req.end();
  });
}

(async () => {
  const out = [];
  for (let i = 0; i < names.length; i += 8) out.push(...(await Promise.all(names.slice(i, i + 8).map(probe))));
  const blocked = out.filter((r) => r.status === 403), odd = out.filter((r) => r.status !== 403 && (r.status < 200 || r.status >= 300));
  console.log(out.length + ' HTTPS functions checked: ' + (out.length - blocked.length - odd.length) + ' public');
  blocked.forEach((r) => console.log('PRIVATE (403, missing allUsers invoker): ' + r.name));
  odd.forEach((r) => console.log('UNEXPECTED ' + (r.status || r.err) + ': ' + r.name + (r.status === 404 ? ' (not deployed?)' : '')));
  process.exit(blocked.length ? 1 : 0);
})();
