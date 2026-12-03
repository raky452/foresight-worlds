#!/usr/bin/env bash
# One-time Google Cloud setup and deploy for Technoforesight CMS Cloud.
# Run in Google Cloud Shell (already signed in), from the repo root:
#   bash apps/technoforesight-cms/scripts/setup-gcp.sh <project-id> [step]
# Steps: all (default), project, services, data, auth, deploy, jobs, budget.
# Add staff (no passwords): setup-gcp.sh <project-id> users "email|name|role|phone;..." [site]
# Safe to re-run: each step skips what already exists.
# It never touches DNS: the app is reachable only on its own *.run.app address.
set -euo pipefail

PROJECT="${1:?Usage: setup-gcp.sh <project-id> [step]}"
STEP="${2:-all}"
REGION=asia-south1
SERVICE=cms
BUCKET="${PROJECT}-media"
SA="cms-runner@${PROJECT}.iam.gserviceaccount.com"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ME="$(gcloud config get-value account 2>/dev/null)"
say() { printf '\n\033[1;33m== %s\033[0m\n' "$*"; }
run() { [[ "$STEP" == all || "$STEP" == "$1" ]]; }
token() { gcloud auth print-access-token; }
api() { # api METHOD URL [json]
  curl -sS -X "$1" "$2" -H "Authorization: Bearer $(token)" -H "x-goog-user-project: ${PROJECT}" \
    -H 'Content-Type: application/json' ${3:+-d "$3"}
}

if run project; then
  say "Project ${PROJECT}"
  gcloud projects describe "$PROJECT" >/dev/null 2>&1 || gcloud projects create "$PROJECT" --name="Technoforesight CMS"
  BILLING="$(gcloud billing accounts list --filter=open=true --format='value(name)' | head -1)"
  [[ -n "$BILLING" ]] || { echo "No open billing account found"; exit 1; }
  gcloud billing projects link "$PROJECT" --billing-account="$BILLING" >/dev/null
fi
gcloud config set project "$PROJECT" >/dev/null
gcloud config set run/region "$REGION" >/dev/null

if run services; then
  say "Enabling services"
  gcloud services enable run.googleapis.com firestore.googleapis.com storage.googleapis.com \
    secretmanager.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com \
    iam.googleapis.com iamcredentials.googleapis.com identitytoolkit.googleapis.com \
    firebase.googleapis.com billingbudgets.googleapis.com
fi

if run data; then
  say "Firestore, bucket, service account, secrets"
  gcloud firestore databases describe --database='(default)' >/dev/null 2>&1 || \
    gcloud firestore databases create --location="$REGION" --type=firestore-native
  for spec in "status updatedAt" "authorUid updatedAt"; do
    set -- $spec
    gcloud firestore indexes composite create --collection-group=posts --query-scope=COLLECTION \
      --field-config="field-path=$1,order=ascending" --field-config="field-path=$2,order=descending" --async 2>/dev/null || true
  done
  gcloud firestore indexes composite create --collection-group=posts --query-scope=COLLECTION \
    --field-config=field-path=status,order=ascending --field-config=field-path=authorUid,order=ascending \
    --field-config=field-path=updatedAt,order=descending --async 2>/dev/null || true

  gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1 || \
    gcloud storage buckets create "gs://${BUCKET}" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
  # Browsers upload big epaper PDFs straight to the bucket with signed URLs.
  printf '[{"origin":["*"],"method":["PUT"],"responseHeader":["Content-Type"],"maxAgeSeconds":3600}]' > /tmp/cors.json
  gcloud storage buckets update "gs://${BUCKET}" --cors-file=/tmp/cors.json >/dev/null

  gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || \
    gcloud iam service-accounts create cms-runner --display-name="CMS runtime"
  for role in roles/datastore.user roles/firebaseauth.admin roles/secretmanager.secretAccessor; do
    gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role="$role" --condition=None >/dev/null
  done
  gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --member="serviceAccount:$SA" --role=roles/storage.objectAdmin >/dev/null
  # Lets the app sign upload URLs as itself (no key files anywhere).
  gcloud iam service-accounts add-iam-policy-binding "$SA" --member="serviceAccount:$SA" --role=roles/iam.serviceAccountTokenCreator >/dev/null

  gcloud secrets describe app-encryption-key >/dev/null 2>&1 || \
    head -c 32 /dev/urandom | base64 | tr -d '\n' | gcloud secrets create app-encryption-key --data-file=- --replication-policy=user-managed --locations="$REGION"
  gcloud secrets describe session-secret >/dev/null 2>&1 || \
    head -c 32 /dev/urandom | base64 | tr -d '\n' | gcloud secrets create session-secret --data-file=- --replication-policy=user-managed --locations="$REGION"
fi

if run auth; then
  say "Firebase Auth (email + password sign-in)"
  api GET "https://firebase.googleapis.com/v1beta1/projects/${PROJECT}" | grep -q '"projectId"' || {
    api POST "https://firebase.googleapis.com/v1beta1/projects/${PROJECT}:addFirebase" '{}' >/dev/null; sleep 20; }
  APP_ID="$(api GET "https://firebase.googleapis.com/v1beta1/projects/${PROJECT}/webApps" | python3 -c 'import sys,json; a=json.load(sys.stdin).get("apps",[]); print(a[0]["appId"] if a else "")')"
  if [[ -z "$APP_ID" ]]; then
    api POST "https://firebase.googleapis.com/v1beta1/projects/${PROJECT}/webApps" '{"displayName":"CMS admin"}' >/dev/null; sleep 15
    APP_ID="$(api GET "https://firebase.googleapis.com/v1beta1/projects/${PROJECT}/webApps" | python3 -c 'import sys,json; print(json.load(sys.stdin)["apps"][0]["appId"])')"
  fi
  api POST "https://identitytoolkit.googleapis.com/v2/projects/${PROJECT}/identityPlatform:initializeAuth" '{}' >/dev/null || true
  api PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/${PROJECT}/config?updateMask=signIn.email.enabled,signIn.email.passwordRequired" \
    '{"signIn":{"email":{"enabled":true,"passwordRequired":true}}}' >/dev/null
  echo "Firebase web app: ${APP_ID}"
fi

if run deploy; then
  say "Deploying Cloud Run service ${SERVICE} (build takes ~5 minutes)"
  APP_ID="$(api GET "https://firebase.googleapis.com/v1beta1/projects/${PROJECT}/webApps" | python3 -c 'import sys,json; print(json.load(sys.stdin)["apps"][0]["appId"])')"
  read -r FB_KEY FB_DOMAIN < <(api GET "https://firebase.googleapis.com/v1beta1/projects/${PROJECT}/webApps/${APP_ID}/config" | python3 -c 'import sys,json; c=json.load(sys.stdin); print(c["apiKey"], c["authDomain"])')
  gcloud run deploy "$SERVICE" --source="$APP_DIR" --region="$REGION" --service-account="$SA" \
    --allow-unauthenticated --memory=1Gi --cpu=1 --min-instances=0 --max-instances=4 --concurrency=40 --timeout=300 \
    --set-env-vars="NODE_ENV=production,GOOGLE_CLOUD_PROJECT=${PROJECT},GCS_BUCKET=${BUCKET},DEFAULT_SITE=aksharadarbar,SUPER_ADMINS=${ME},FIREBASE_API_KEY=${FB_KEY},FIREBASE_AUTH_DOMAIN=${FB_DOMAIN},FIREBASE_PROJECT_ID=${PROJECT}" \
    --set-secrets="APP_ENCRYPTION_KEY=app-encryption-key:latest,SESSION_SECRET=session-secret:latest" --quiet
  URL="$(gcloud run services describe "$SERVICE" --format='value(status.url)')"
  HOST="${URL#https://}"
  # Allow sign-in from the run.app address.
  DOMAINS="$(api GET "https://identitytoolkit.googleapis.com/admin/v2/projects/${PROJECT}/config" | python3 -c "import sys,json; d=json.load(sys.stdin).get('authorizedDomains',[]); h='${HOST}'; d+=[h] if h not in d else []; print(json.dumps(d))")"
  api PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/${PROJECT}/config?updateMask=authorizedDomains" "{\"authorizedDomains\":${DOMAINS}}" >/dev/null
  # Password set/reset emails open our own page (not Firebase's default handler).
  api PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/${PROJECT}/config?updateMask=notification.sendEmail.callbackUri" \
    "{\"notification\":{\"sendEmail\":{\"callbackUri\":\"${URL}/admin/auth-action\"}}}" | grep -o '"callbackUri"[^,}]*' || true
  echo "Live at: ${URL}"
fi

if run jobs; then
  say "Jobs: bootstrap site, then copy content"
  IMAGE="$(gcloud run services describe "$SERVICE" --format='value(spec.template.spec.containers[0].image)')"
  ENVS="NODE_ENV=production,GOOGLE_CLOUD_PROJECT=${PROJECT},GCS_BUCKET=${BUCKET},AUTH_MODE=firebase,DATA_BACKEND=firestore,STORAGE_BACKEND=gcs"
  gcloud run jobs deploy cms-bootstrap --image="$IMAGE" --region="$REGION" --service-account="$SA" \
    --set-env-vars="$ENVS" --set-secrets="APP_ENCRYPTION_KEY=app-encryption-key:latest" \
    --command=node --args="scripts/bootstrap-site.js,--admin,${ME}" --max-retries=0 --quiet
  gcloud run jobs execute cms-bootstrap --region="$REGION" --wait
  gcloud run jobs deploy cms-import --image="$IMAGE" --region="$REGION" --service-account="$SA" \
    --set-env-vars="$ENVS" --set-secrets="APP_ENCRYPTION_KEY=app-encryption-key:latest" \
    --memory=2Gi --cpu=2 --task-timeout=8h --max-retries=1 \
    --command=node --args="importer/run.js,--site,aksharadarbar,--base,https://www.aksharadarbar.com,--concurrency,6" --quiet
  echo "Start the content copy with: gcloud run jobs execute cms-import --region=${REGION}"
fi

if run budget; then
  say "Budget alert"
  BILLING="$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)' | sed 's#billingAccounts/##')"
  CUR="$(gcloud billing accounts describe "$BILLING" --format='value(currencyCode)')"
  AMOUNT=$([[ "$CUR" == INR ]] && echo 1300 || echo 15)
  gcloud billing budgets list --billing-account="$BILLING" --format='value(displayName)' | grep -qx "Technoforesight CMS" || \
    gcloud billing budgets create --billing-account="$BILLING" --display-name="Technoforesight CMS" \
      --budget-amount="${AMOUNT}${CUR}" --filter-projects="projects/${PROJECT}" \
      --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0
fi

if [[ "$STEP" == users ]]; then
  say "Adding staff accounts"
  IMAGE="$(gcloud run services describe "$SERVICE" --format='value(spec.template.spec.containers[0].image)')"
  gcloud run jobs deploy cms-users --image="$IMAGE" --region="$REGION" --service-account="$SA" \
    --set-env-vars="NODE_ENV=production,GOOGLE_CLOUD_PROJECT=${PROJECT},GCS_BUCKET=${BUCKET},AUTH_MODE=firebase,DATA_BACKEND=firestore,STORAGE_BACKEND=gcs" \
    --set-secrets="APP_ENCRYPTION_KEY=app-encryption-key:latest" --max-retries=0 \
    --command=node --args="scripts/add-users.js,--site,${4:-aksharadarbar},--users,${3:?users list}" --quiet
  gcloud run jobs execute cms-users --region="$REGION" --wait
  gcloud logging read "resource.type=cloud_run_job AND resource.labels.job_name=cms-users" --limit=20 --format='value(textPayload)' --freshness=10m
fi

say "Done (${STEP})"
