# MIP decryption service

A small .NET 10 minimal API that reads Microsoft Information Protection (MIP) protected content for the second-brain
Worker. It runs as a Cloudflare Container behind a Durable Object (`MipDecryptor`). It holds no secrets and keeps no
state between requests except in-memory caches. The Worker sends short-lived access tokens with every request.

It wraps the MIP File SDK (`Microsoft.InformationProtection.File.Ubuntu2404` 1.18.148) and listens on
`0.0.0.0:8080`. A request body is limited to 16 MB. The Worker sends no file over 10 MB.

## Contract

Files travel as raw bytes in both directions, so neither side base64-encodes them. Every `POST` has the file as its
body, with `Content-Type: application/octet-stream`, and these headers.

| Header | Value |
| --- | --- |
| `X-Mip-Identity` | The user's UPN. |
| `X-Mip-Client-Id` | The Entra app id. MIP uses it as the ApplicationId. |
| `X-Mip-Tokens` | base64url of the UTF-8 JSON object `{ "<resource URL>": "<access token>" }`. |
| `X-Mip-Name` | `/decrypt` only. The file name, URI-encoded (`encodeURIComponent`). |

| Endpoint | 200 response |
| --- | --- |
| `GET /health` | `ok` |
| `POST /decrypt` | The output bytes, with `X-Mip-Protected: true` or `false`, `X-Mip-Name`, and an optional `X-Mip-Label`. Both names are URI-encoded. |
| `POST /inspect-rpmsg` | One frame with `Content-Type: application/x-mip-rpmsg-frame`, described below. |

- `/decrypt` answers `X-Mip-Protected: false` and the input bytes when the file is not protected. That check needs
  no token. For a protected file it answers the decrypted bytes under the SDK's output name, so a `.pfile` wrapper
  comes back with the original extension.
- `/inspect-rpmsg` decrypts a `message.rpmsg`. Its frame is a length prefix, a JSON head, and the parts, back to back.

```text
uint32 N (big-endian) | N bytes of UTF-8 JSON head | body | attachment 0 | attachment 1 | ...

head = { bodyType: "html" | "rtf" | "text" | "unknown", bodyLength, attachments: [{ name, length }], codePage? }
```

  The parts follow the head in the order it lists them, each with the length it names. The frame ends after the
  last attachment. The Worker reads it as one buffer and views each part in place, so a part is never copied.
  `codePage` is present when the SDK reports one.
- An error answers `Content-Type: application/json` with `{ error, code, resource? }` and one of these codes.

| Code | Status | When |
| --- | --- | --- |
| `no_token` | 401 | The SDK asked for a resource the request has no token for. `resource` names it. |
| `access_denied` | 403 | The user has no rights, or the token was refused. |
| `not_protected` | 422 | The data is not a protected message. |
| `unsupported` | 422, 413 | The format is not supported, the body is not readable, or the request is over 16 MB. |
| `internal` | 400, 500, 502 | A malformed request, an SDK failure, or a network failure. |

### Token matching

The SDK asks for a token per resource. The container picks, in order, a key equal to the resource (case and trailing
slash ignored), a key with the same host, and for any `aadrm.com` host (such as `api.aadrm.com` or a tenant-specific
`*.rms.*.aadrm.com`) the key whose host is `aadrm.com` or ends in `.aadrm.com`. A miss returns `no_token`.

The engine is protection-only, so decrypting needs the `https://aadrm.com` token. The sync service token is accepted
but not required.

### Egress and token safety

The container reaches only Microsoft hosts. `MipDecryptor` in the Worker turns internet access off, intercepts HTTPS,
and sets `allowedHosts` to `*.aadrm.com`, `*.microsoftonline.com`, `login.windows.net`, `*.protection.outlook.com`,
`*.o365syncservice.com`, `*.informationprotection.azure.com` and `*.events.data.microsoft.com` (the SDK's minimal
telemetry). Cloudflare re-signs the intercepted HTTPS with a CA it mounts at run time, so `entrypoint.sh` adds that CA
to the system trust store as root and then runs the app as the unprivileged `app` user.

The auth delegate answers a token challenge only when its authority is `https://login.microsoftonline.com`,
`login.windows.net`, `login.microsoftonline.us` or `login.chinacloudapi.cn`. Any other authority gets no token.

## Build and run

The image is `linux/amd64` only, because the MIP SDK has no arm64 build. Run these from the repository root.

```sh
docker build --platform linux/amd64 -t mip-local apps/mip
docker run --rm --platform linux/amd64 -p 8080:8080 mip-local
curl http://127.0.0.1:8080/health
```

Try a file that is not protected. The tokens can be dummies because nothing needs them. The reply is the same
bytes with `X-Mip-Protected: false`.

```sh
printf 'hello' > /tmp/note.txt
curl -s -D - -X POST http://127.0.0.1:8080/decrypt \
  -H 'content-type: application/octet-stream' \
  -H 'x-mip-identity: user@example.com' \
  -H 'x-mip-client-id: 00000000-0000-0000-0000-000000000000' \
  -H "x-mip-tokens: $(printf '{}' | base64 | tr '+/' '-_' | tr -d '=')" \
  -H 'x-mip-name: note.txt' \
  --data-binary @/tmp/note.txt
```

Unit tests cover the token matcher, the auth flow, the wire format and the error mapping. They run on any host with the .NET 10 SDK,
because they never load the native SDK.

```sh
dotnet test apps/mip/tests/Mip.Tests
```

The SDK's Ubuntu package ships its managed wrapper in a legacy `lib/dotnet` folder, so `Mip.csproj` references it
explicitly and copies the native libraries into the output, as in
[Azure-Samples/MipSDK-File-Dotnet](https://github.com/Azure-Samples/MipSDK-File-Dotnet).
