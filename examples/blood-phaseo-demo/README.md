# Blood Phaseo demo

A small [Blood](https://github.com/anomalyco/blood) program that calls Phaseo Gateway's Responses API with the first-party `http` package and `tls.awslc`.

Blood is early pre-alpha (0.0.x). Its language, packages, and TLS/crypto are unaudited and change without backward compatibility.

## Setup

```bash
blood new phaseo-demo
cd phaseo-demo
blood pkg add http
blood pkg add tls.awslc
blood pkg lock
```

Paste the `Dep` and `Grant` lines printed by `blood pkg add` into `package.blood`, then copy `main.blood` from this folder.

## Run

```bash
export PHASEO_API_KEY="phaseo_v1_sk_..."
blood test
blood check
blood lint
blood run
```

`blood test` uses `http.Client.Stub` and does not call the network. `blood run` sends one live request using `phaseo/free`.

## Verified locally

With Blood 0.0.30 on Linux x86_64:

- `blood check` -> `ok: check`
- `blood test` -> `ok listed=0 picked=1 executed=1 passed=1 failed=0 skipped=0 refused=0`
- `blood lint` -> `ok: 0 lint findings`
- `blood build phaseo_demo.main -o /tmp/phaseo-demo` -> `ok: built phaseo_demo.main`
