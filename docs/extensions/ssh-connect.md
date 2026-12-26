---
title: "SSH Connect extension"
description: "The idea behind the SSH Connect extension and its features"
---

# SSH Connect extension

Opens a cluster whose kubeconfig lives on another machine, over SSH. The kubeconfig and its
credentials stay on that machine; the cluster appears in the Freelens catalog like any other.

## Contents

- [How it connects](#how-it-connects)
- [What each side needs](#what-each-side-needs)
- [Connecting](#connecting)
- [Features](#features)
- [When it fails](#when-it-fails)
- [What it will not do](#what-it-will-not-do)

## How it connects

```mermaid
flowchart LR
  F["Freelens"] -->|HTTPS on loopback,<br/>one token per session| G["local gateway"]
  G -->|private Unix sockets over SSH| P["kubectl proxy<br/><i>on the SSH server</i>"]
  P -->|the remote context's credentials| K["Kubernetes API"]
```

`kubectl` on the server reads the context with its relative files, CA and credential plugins, and
verifies the API's certificate there. The API may run on the server or only be reachable from it.

## What each side needs

| Side | Needs |
|------|-------|
| Your machine | OpenSSH with Unix socket forwarding, and OpenSSL |
| The SSH server | Unix, Python 3 and `kubectl`; an sshd that permits stream local forwarding |
| SSH | Public-key authentication, and a host key OpenSSH already trusts |
| The remote context | An HTTPS API with certificate verification on |

## Connecting

1. In the catalog, press **+** and choose **Add remote kubeconfig**. The same screen is in
   Preferences, under `@freelens-addons/ssh-connect`.
2. Enter the SSH server, an alias from the SSH configuration or `user@host`, and the full path of
   the kubeconfig on it.
3. Press **List contexts**, choose one, and optionally name it for the catalog.
4. Press **Connect**, then open the cluster from the catalog.

The identity comes from the SSH configuration. **Authentication** accepts another identity file or
the ssh-agent, which is off by default.

## Features

| Feature | Note |
|---------|------|
| Saved connections | Each with its state, kept across restarts. They start disconnected |
| SSH Connect category | In the catalog's menu, the saved connections with their state. Press one to connect and open its cluster; its **⋮** menu disconnects, edits or pins it |
| Name in the catalog | Changes without a new SSH session. Without one, the context and server; an EKS ARN is shortened to its cluster name |
| Hidden context | The catalog and Preferences hide a connection's context until you press the eye. A connection without a name of its own still shows it in its name |
| Always in Clusters | Each saved connection, disconnected while its SSH session is down. Opening it connects first. If the session is lost, Freelens returns to the catalog |
| Several at once | Contexts with the same name on different servers stay apart |
| What is saved | Server, kubeconfig path, context and name. Never the identity file or the agent choice |

## When it fails

| Message | Cause |
|---------|-------|
| The SSH server did not answer | The machine is off, or its address, port or network is wrong |
| SSH host identity could not be verified | The host key is not in `known_hosts`. Connect once with `ssh` |
| SSH public-key authentication failed | The key is not the configured one, or it needs the agent |
| The SSH host needs python3 and kubectl | One is missing from the server's non-interactive `PATH` |
| The remote kubeconfig or selected context could not be read | Wrong path, a folder, or no permission to read it |
| The remote context must use HTTPS | A plain HTTP server, or `insecure-skip-tls-verify` |

## What it will not do

- Open a pod's terminal or forward a port. The gateway does not support HTTP upgrades.
- Limit what you can change. The remote context's RBAC decides.
- Copy the remote credentials to your machine.
