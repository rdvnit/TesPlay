# Security policy

## Supported versions

Security fixes go into the latest release. Please update to it before you report a problem, and check that the problem is still there.

## Report a vulnerability

Report it privately: open the repository's **Security** tab and choose **Report a vulnerability**, or go straight to the [private report form](https://github.com/rdvnit/TesPlay/security/advisories/new). Please don't open a public issue or pull request for it.

Include what you can of the following:

- the TesPlay version, and whether you run it with Docker or natively
- the steps to reproduce the problem
- what someone could do with it, and what access they need first (none, a member account, the owner account)
- the relevant settings, such as `PUBLIC_URL` and `TRUST_PROXY`, and what sits in front of TesPlay

Remove passwords, tokens, provider addresses and other private details from logs and screenshots.

The [deployment guide](docs/deployment.md) covers a safe setup behind a proxy or tunnel.
