FROM rancher/k3s:v1.36.4-k3s1@sha256:edad48e12bf81c3a09ac1c05c0c0ffaaa22145980b989d6fae84543a76b83657 AS kubernetes

FROM debian@sha256:3783cc01769c7b2b1b83a5c5ad96c815348e28ed7da68e2e3687004faa906251

ARG USER_UID=1000
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends openssh-server python3     && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_*     && mkdir -p /run/sshd     && useradd --create-home --uid "${USER_UID}" lab     && passwd --delete lab

COPY --from=kubernetes /bin/k3s /usr/local/bin/kubectl
COPY sshd_config /etc/ssh/sshd_config

CMD ["/usr/sbin/sshd", "-D", "-e"]
