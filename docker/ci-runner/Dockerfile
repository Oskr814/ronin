# The CI runner of a product repo (#474): GitHub's runner image, the build
# tools that GitHub's own runners carry and a native package may need, and
# ronin's hooks. See entrypoint.sh.
FROM ghcr.io/actions/actions-runner:2.338.0
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential \
 && rm -rf /var/lib/apt/lists/*
COPY entrypoint.sh turn-start.sh turn-end.sh /ci-runner/
ENV ACTIONS_RUNNER_HOOK_JOB_STARTED=/ci-runner/turn-start.sh \
    ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/ci-runner/turn-end.sh
ENTRYPOINT ["/ci-runner/entrypoint.sh"]
CMD ["run"]
