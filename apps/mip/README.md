# MIP decryption service

A small .NET 10 minimal API that reads Microsoft Information Protection (MIP) protected content for the second-brain
Worker. It runs as a Cloudflare Container behind a Durable Object (`MipDecryptor`). It holds no secrets and keeps no
state between requests except in-memory caches. The Worker sends short-lived access tokens with every request.

It wraps the MIP File SDK (`Microsoft.InformationProtection.File.Ubuntu2404` 1.18.148) and listens on
`0.0.0.0:8080`. Request bodies are limited to 30 MB, which is about 22 MB of file once base64 is counted.

## Contract

All endpoints except `/health` take `POST` with `Content-Type: application/json` and answer JSON. Bytes are base64.

```ts
type MipAuth = {
  identity: string;                 // user UPN
  clientId: string;                 // Entra app id, used as the MIP ApplicationId
  tokens: Record<string, string>;   // resource URL -> access token
};
```

| Endpoint | Request | 200 response |
| --- | --- | --- |
| `GET /health` | | `ok` |
| `POST /decrypt` | `{ auth, name, data }` | `{ protected, name, data, label? }` |
| `POST /inspect-rpmsg` | `{ auth, data }` | `{ bodyType, body, attachments: [{ name, data }], codePage? }` |

- `/decrypt` returns `protected: false` and the original bytes when the file is not protected. That check needs no
  token. For a protected file it returns the decrypted bytes under the SDK's output name, so a `.pfile` wrapper comes
  back with the original extension.
- `/inspect-rpmsg` decrypts a `message.rpmsg`. `bodyType` is `html`, `rtf`, `text` or `unknown`. `codePage` is an
  addition to the contract and is present when the SDK reports one.
- Errors are `{ error, code, resource? }` with these codes.

| Code | Status | When |
| --- | --- | --- |
| `no_token` | 401 | The SDK asked for a resource the request has no token for. `resource` names it. |
| `access_denied` | 403 | The user has no rights, or the token was refused. |
| `not_protected` | 422 | The data is not a protected message. |
| `unsupported` | 422, 413 | The format is not supported, the body is not readable, or the request is over 30 MB. |
| `internal` | 400, 500, 502 | A malformed request, an SDK failure, or a network failure. |

### Token matching

The SDK asks for a token per resource. The container picks, in order, a key equal to the resource (case and trailing
slash ignored), a key with the same host, and for any `aadrm.com` host (such as `api.aadrm.com` or a tenant-specific
`*.rms.*.aadrm.com`) the key whose host is `aadrm.com` or ends in `.aadrm.com`. A miss returns `no_token`.

The engine is protection-only, so decrypting needs the `https://aadrm.com` token. The sync service token is accepted
but not required.

## Build and run

The image is `linux/amd64` only, because the MIP SDK has no arm64 build. Run these from the repository root.

```sh
docker build --platform linux/amd64 -t mip-local apps/mip
docker run --rm --platform linux/amd64 -p 8080:8080 mip-local
curl http://127.0.0.1:8080/health
```

Try a file that is not protected. The tokens can be dummies because nothing needs them.

```sh
curl -s -X POST http://127.0.0.1:8080/decrypt -H 'content-type: application/json' -d '{
  "auth": { "identity": "user@example.com", "clientId": "00000000-0000-0000-0000-000000000000", "tokens": {} },
  "name": "note.txt",
  "data": "'"$(printf 'hello' | base64)"'"
}'
```

Unit tests cover the token matcher, the auth flow and the error mapping. They run on any host with the .NET 10 SDK,
because they never load the native SDK.

```sh
dotnet test apps/mip/tests/Mip.Tests
```

The SDK's Ubuntu package ships its managed wrapper in a legacy `lib/dotnet` folder, so `Mip.csproj` references it
explicitly and copies the native libraries into the output, as in
[Azure-Samples/MipSDK-File-Dotnet](https://github.com/Azure-Samples/MipSDK-File-Dotnet).
