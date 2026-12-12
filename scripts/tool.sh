#!/usr/bin/env bash

set -e

case "$1" in
    migrate)
        DOCKER_HOST="ssh://root@amixan.com" docker exec -t vbm-upload-browser-1 vbm-upload migrate
        ;;
    dump)
        DOCKER_HOST="ssh://root@amixan.com" docker exec -t vbm-upload-database-1 pg_dump -U vbm -a > /tmp/prod.sql
        ;;
    *)
        echo "don't know command $1"
        ;;
esac
