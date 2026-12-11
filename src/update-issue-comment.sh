#!/bin/bash

set -euo pipefail

echo "| Check | Result |" > result.md
echo "|---|---|" >> result.md

if [ $HAS_GITHUB_FOLDER == false  ]; then
    echo "| No .github folder found | ⛔️ |" >> result.md    
fi

if [ $HAS_WORKFLOWS_FOLDER == false ]; then
    echo "| No Workflows found | ⛔️ |" >> result.md
fi

if [ $HAS_DEPENDABOT_CONFIGURATION == true ]; then
    echo "| Dependabot configuration found | ✅ |" >> result.md
else
    echo "| No Dependabot configuration found | ⛔️ |" >> result.md
fi

if [ $HAS_CODEQL_INIT == true ]; then
    echo "| CodeQL Init found in $WORKFLOW_WITH_CODEQL_INIT | ✅ |" >> result.md
else
    echo "| No CodeQL Init found | ⛔️ |" >> result.md
fi

if [ $HAS_CODEQL_ANALYZE == true ]; then
    echo "| CodeQL Analyze found in $WORKFLOW_WITH_CODEQL_ANALYZE | ✅ |" >> result.md
else
    echo "| No CodeQL Analyze found | ⛔️ |" >> result.md
fi

if [ $ACTION_USES_DOCKER == true ]; then
    echo "| Uses Docker container | ℹ️ |" >> result.md

    if [ "$HAS_LOW_MEDIUM_ISSUES" == true ]; then
        echo "| $LOW_MEDIUM_ISSUES LOW or MEDIUM Trivy vulnerability or secret findings | ⚠️ |" >> result.md
    elif [ "$HAS_LOW_MEDIUM_ISSUES" == false ]; then
        echo "| No LOW or MEDIUM Trivy vulnerability or secret findings | ✅ |" >> result.md
    else
        echo "| LOW or MEDIUM Trivy findings unavailable | ⚠️ |" >> result.md
    fi

    if [ "$HAS_HIGH_CRITICAL_ISSUES" == true ]; then
        echo "| $HIGH_CRITICAL_ISSUES HIGH or CRITICAL Trivy vulnerability or secret findings | ⛔️ |" >> result.md
    elif [ "$HAS_HIGH_CRITICAL_ISSUES" == false ]; then
        echo "| No HIGH or CRITICAL Trivy vulnerability or secret findings | ✅ |" >> result.md
    else
        echo "| HIGH or CRITICAL Trivy findings unavailable | ⚠️ |" >> result.md
    fi
fi

cat result.md
