#!/bin/bash

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/github-output.sh"

function github_folder_checks() {
    echo "Checking for files in the .github folder"
    if [ ! -d "action/.github" ]; then
        write_output has_github_folder false
        write_output has_workflows_folder false
        write_output has_dependabot_configuration false
        write_output has_codeql_init false
        write_output has_codeql_analyze false
        return
    fi

    write_output has_github_folder true
    if [ -f action/.github/dependabot.yml ] || [ -f action/.github/dependabot.yaml ]; then
        write_output has_dependabot_configuration true
    else
        write_output has_dependabot_configuration false
    fi

    if [ ! -d "action/.github/workflows" ]; then
        write_output has_workflows_folder false
        write_output has_codeql_init false
        write_output has_codeql_analyze false
        return
    fi

    write_output has_workflows_folder true
    local workflow match init_files="" analyze_files=""
    local -a workflows
    shopt -s nullglob
    workflows=(action/.github/workflows/*.yml action/.github/workflows/*.yaml)
    shopt -u nullglob
    for workflow in "${workflows[@]}"; do
        if grep -Fq 'uses: github/codeql-action/init' "$workflow"; then
            init_files+="${init_files:+, }$workflow"
        else
            match=$?
            if [ "$match" -ne 1 ]; then return "$match"; fi
        fi
        if grep -Fq 'uses: github/codeql-action/analyze' "$workflow"; then
            analyze_files+="${analyze_files:+, }$workflow"
        else
            match=$?
            if [ "$match" -ne 1 ]; then return "$match"; fi
        fi
    done
    if [ -n "$init_files" ]; then
        write_output workflow_with_codeql_init "$init_files"
        write_output has_codeql_init true
    else
        write_output has_codeql_init false
    fi
    if [ -n "$analyze_files" ]; then
        write_output workflow_with_codeql_analyze "$analyze_files"
        write_output has_codeql_analyze true
    else
        write_output has_codeql_analyze false
    fi
}

function action_docker_checks() {
    echo "Checking for docker configuration"
    local metadata using image low_medium high_critical
    if [ -f action/action.yml ]; then
        metadata=action/action.yml
    elif [ -f action/action.yaml ]; then
        metadata=action/action.yaml
    else
        echo "Action metadata not found at the repository root" >&2
        return 1
    fi
    using=$(yq e '.runs.using' "$metadata")
    if [ -z "$using" ] || [ "$using" = null ]; then
        echo "Action metadata has no runs.using value" >&2
        return 1
    fi
    case "$using" in
        docker) ;;
        composite | node[0-9]*) write_output action_uses_docker false; return ;;
        *) echo "Unsupported action runs.using value: $using" >&2; return 1 ;;
    esac

    write_output action_uses_docker true
    image=$(yq e '.runs.image' "$metadata")
    if [ -z "$image" ] || [ "$image" = null ]; then
        echo "Docker action metadata has no runs.image value" >&2
        return 1
    fi
    if [ "$image" != Dockerfile ] && { [[ "$image" != docker://* ]] || [ -z "${image#docker://}" ]; }; then
        echo "Unsupported Docker action image: $image" >&2
        return 1
    fi

    echo "Installing trivy"
    sudo apt-get install wget apt-transport-https gnupg lsb-release
    wget -qO - https://aquasecurity.github.io/trivy-repo/deb/public.key | sudo apt-key add -
    echo deb https://aquasecurity.github.io/trivy-repo/deb "$(lsb_release -sc)" main | sudo tee -a /etc/apt/sources.list.d/trivy.list
    sudo apt-get update
    sudo apt-get install trivy

    if [ "$image" = Dockerfile ]; then
        image="action-checkout/$ACTION"
        docker build -t "$image" action/
        trivy --quiet image --format json "$image" > issues
        docker image rm "$image"
    else
        image=${image#docker://}
        trivy --quiet image --format json "$image" > issues
    fi

    # Do not interpret invalid or incomplete scan output as zero findings.
    if ! jq -e '
        type == "object" and (.SchemaVersion | type == "number") and
        .ArtifactType == "container_image" and
        (.ArtifactName | type == "string" and length > 0) and
        ((.Results == null) or (.Results | type == "array")) and
        all(.Results[]?;
            type == "object" and
            all(.Vulnerabilities, .Secrets;
                . == null or (type == "array" and all(.[];
                    type == "object" and
                    (.Severity == "UNKNOWN" or .Severity == "LOW" or .Severity == "MEDIUM" or
                     .Severity == "HIGH" or .Severity == "CRITICAL")))))
    ' issues > /dev/null; then
        echo "Trivy returned invalid or incomplete JSON results" >&2
        return 1
    fi
    low_medium=$(jq '[.Results[]? | (.Vulnerabilities[]?, .Secrets[]?) | select(.Severity == "LOW" or .Severity == "MEDIUM")] | length' issues)
    high_critical=$(jq '[.Results[]? | (.Vulnerabilities[]?, .Secrets[]?) | select(.Severity == "HIGH" or .Severity == "CRITICAL")] | length' issues)
    write_output low_medium_issues "$low_medium"
    write_output high_critical_issues "$high_critical"
    if [ "$low_medium" -gt 0 ]; then
        write_output has_low_medium_issues true
    else
        write_output has_low_medium_issues false
    fi
    if [ "$high_critical" -gt 0 ]; then
        write_output has_high_critical_issues true
    else
        write_output has_high_critical_issues false
    fi
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    github_folder_checks
    action_docker_checks
fi
