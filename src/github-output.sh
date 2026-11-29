#!/bin/bash

function write_output() {
    local name="$1"
    local value="$2"

    if [[ "$value" == *$'\n'* ]]; then
        local delimiter="gh-actions-output"
        while [[ "$value" == *"$delimiter"* ]]; do
            delimiter="${delimiter}_"
        done
        {
            printf '%s<<%s\n' "$name" "$delimiter"
            printf '%s\n' "$value"
            printf '%s\n' "$delimiter"
        } >> "$GITHUB_OUTPUT"
    else
        printf '%s=%s\n' "$name" "$value" >> "$GITHUB_OUTPUT"
    fi
}
