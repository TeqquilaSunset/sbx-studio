# Agent instructions

<!-- image shell_tools_deny v0.3.0 -->

## Agent

This image has no agent: connect with a terminal session. The `agent` user and the workspace layout come from the base template.

## Tools

### node

Node.js 26.15.0 (LTS Lithium) is installed into /usr/local; `node` and `npm` are on PATH. Installing npm packages needs the npm network group (registry.npmjs.org).

### python

CPython 3.12.16 (python-build-standalone) is installed into /usr/local; `python3` and `pip3` are on PATH. Install project packages into a virtualenv under the workspace; PyPI needs the pypi network group.
