FROM python:3.12-alpine
COPY init /init
COPY agent.py /agent.py
RUN chmod 0755 /init && chmod 0644 /agent.py && mkdir -p /proc /sys /dev /tmp /work
