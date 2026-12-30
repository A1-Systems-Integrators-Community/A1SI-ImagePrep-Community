# Security policy

## Reporting a vulnerability

Please report a vulnerability **privately**, not in a public issue, discussion or pull request.

- [Open a private report](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/security/advisories/new) (the "Report a
  vulnerability" button on this repository's Security tab), or
- email **support@a1si.com** with "Security" in the subject.

Include what you found, the version or commit, the operating system, and the steps to reproduce it; a proof of concept
helps. Please do not attach a real person's images or personal data.

We acknowledge a report within **5 business days** and will tell you what we decide. We ask for **90 days** to
release a fix before you disclose publicly, and we credit you in the release notes unless you prefer not to be named.
We do not pursue researchers who act in good faith, stay within this policy, and do not harm other people's data.

## What is in scope

A1SI ImagePrep Community is a desktop application. Its engine has no network port: the app reaches it on a private socket (a
named pipe on Windows), and every request carries a per-launch token. So these are in scope:

- a way to reach the engine from another machine, another local user, or a web page (the private socket, the
  Host and Origin checks, the launch token);
- a crafted image or archive that escapes the file and resource limits, runs code, or reads or writes
  outside the library;
- a way for another user of the computer, or a web page, to read the library, the account's password hash or the stored
  secrets, or a way past the locked app through its own API;
- a flaw in how the installers or the packaged application are built or verified.

Out of scope: attacks that need an already-compromised machine or an administrator account; the lock screen as
protection against someone, or a program, with access to the same user's files (it is a privacy screen, not encryption,
and the application says so); denial of service by an image the user chose to open that is merely very large; and
reports from automated scanners without a demonstrated impact.

## What the app does not protect you from

The image decoders are native code. They run in worker processes of their own, with limits on time, memory and what
Node lets them do, but **the operating system does not confine them**: an exploit in a decoder runs with your user
account's access to files and to the network. Such a flaw is in scope, and we want to hear about it.

## Supported versions

Only the latest release receives security fixes. Until the first release that is the `main` branch.
