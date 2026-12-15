# Agent instructions

<!-- image opencode_tools v1.2.0 -->

## Agent

OpenCode is installed as `opencode`. The agent server autostarts on port 4096 inside the sandbox; the host publishes it on 127.0.0.1. Provider endpoints and model catalogs are allowed separately through the image network rules.

## Tools

### dotnet

The .NET SDK 10.0.405 is installed under /usr/share/dotnet; `dotnet` is on PATH. Run `dotnet restore`, `dotnet build` and `dotnet test` as usual — NuGet restore needs the nuget.org network group. Telemetry is disabled.

### python

CPython 3.12.16 (python-build-standalone) is installed into /usr/local; `python3` and `pip3` are on PATH. Install project packages into a virtualenv under the workspace; PyPI needs the pypi network group.

### node

Node.js 26.15.0 (LTS Lithium) is installed into /usr/local; `node` and `npm` are on PATH. Installing npm packages needs the npm network group (registry.npmjs.org).

## Image

Before reporting a task done, run `dotnet build` and the tests.
