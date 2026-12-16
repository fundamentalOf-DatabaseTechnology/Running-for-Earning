FROM apache/superset:6.1.0
USER root
# git is needed to pip-install the forked driver straight from GitHub.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git \
 && rm -rf /var/lib/apt/lists/*
# Dremio SQLAlchemy dialect (dremio+flight://) into Superset's venv, pinned so Superset's own deps
# (notably SQLAlchemy 1.4) are never upgraded. Uses the lenoyjacob fork (pinned commit), which fixes
# the "datetime64[ms]" type error on DATE/TIMESTAMP columns (e.g. gold.daily_points) in SQL Lab.
ARG DREMIO_DRIVER_REF=6f199ba0214c98c60a2fc4fbec864e48e03ae319
RUN uv pip freeze --python /app/.venv/bin/python | grep "==" > /tmp/constraints.txt \
 && uv pip install --python /app/.venv/bin/python --no-cache -c /tmp/constraints.txt \
      "sqlalchemy-dremio @ git+https://github.com/lenoyjacob/sqlalchemy_dremio.git@${DREMIO_DRIVER_REF}" \
 && rm /tmp/constraints.txt
USER superset
