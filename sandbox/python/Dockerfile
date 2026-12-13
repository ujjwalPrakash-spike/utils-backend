FROM python:3.13-slim
COPY --chmod=0444 worker.py /opt/dockstation/worker.py
USER 65532:65532
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/python3", "-IB", "/opt/dockstation/worker.py"]
