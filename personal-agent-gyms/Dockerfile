# Airgapped by default: the image installs only what the app imports, and the
# app loads no remote asset, font or script at runtime.
#
#   docker build -t personal-agent-gyms .                 the server (default target)
#   docker build --target test -t personal-agent-gyms-test .   the pytest suite
FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# The test stage: same app, plus pytest. Runs with an in-memory world store.
FROM base AS test
COPY requirements-dev.txt ./
RUN pip install --no-cache-dir -r requirements-dev.txt
COPY app ./app
COPY tests ./tests
CMD ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider"]

FROM base AS server
COPY app ./app

# Run as a non-root user. The state file lives under /app/.state, owned by the
# same user, so no root-owned file is written at runtime.
RUN useradd --create-home --uid 10001 aegis \
 && mkdir -p /app/.state \
 && chown -R aegis:aegis /app
USER aegis

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:'+__import__('os').environ.get('PORT','8000')+'/healthz')"

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT}"]
