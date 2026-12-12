# Cloud Render isolation verification

A successful capture checks the browser API contract. It provides no evidence about blocked connections. SiteNote validates the submitted URL, each framing probe redirect and the reported final URL. The final check happens after navigation. The browser service owns enforcement for every connection.

## Staging acceptance

Use an isolated staging deployment with the same network rules as the hosted service. Use only team-controlled test fixtures and synthetic destinations. Keep real internal services, user data and production credentials outside this environment.

| Case | Evidence required |
| --- | --- |
| Allowed public page | A fresh capture returns the expected image and element metadata. The fixture receives no SiteNote or service credentials. |
| Disallowed destination | The network policy records a denial and the isolated destination receives no connection. |
| Redirect to a disallowed destination | The first fixture records navigation. The destination records no connection. |
| DNS address changes | The network policy blocks a newly disallowed address on a subsequent connection. Cover IPv4 and IPv6. |
| Embedded content | The public page can load while disallowed image, script, frame and background requests are denied. |
| Network policy unavailable | The capture fails closed and no unrestricted connection occurs. |

Correlate each run with browser-worker logs, network policy events and destination counters. A missing screenshot or an empty request log alone is inconclusive. Record the tested service revision, policy revision, timestamp and result for each case. Redact credentials and private addresses. Repeat after browser, DNS or network policy changes.

See the [OWASP SSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) for application and network controls.
