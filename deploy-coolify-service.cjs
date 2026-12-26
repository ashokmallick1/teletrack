/**
 * Deploys the TeleTrack service stack to Coolify via REST API.
 * All credentials and environment-specific identifiers must be supplied via env vars.
 */
function requireEnv(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

async function main() {
  const coolifyUrl = requireEnv('COOLIFY_API_URL').replace(/\/$/, '');
  const coolifyToken = requireEnv('COOLIFY_API_TOKEN');
  const projectUuid = requireEnv('COOLIFY_PROJECT_UUID');
  const serverUuid = requireEnv('COOLIFY_SERVER_UUID');
  const destinationUuid = requireEnv('COOLIFY_DESTINATION_UUID');
  const environmentName = process.env.COOLIFY_ENVIRONMENT || 'production';

  const evoDbPassword = requireEnv('EVOLUTION_DB_PASSWORD');
  const evoApiKey = requireEnv('EVOLUTION_API_KEY');
  const evoWebhookSecret = requireEnv('EVOLUTION_WEBHOOK_SECRET');
  const jwtSecret = requireEnv('JWT_SECRET');
  const corsOrigins = requireEnv('CORS_ORIGINS');
  const publicWebUrl = requireEnv('PUBLIC_WEB_URL');
  const publicApiUrl = requireEnv('PUBLIC_API_URL');
  const tunnelToken = process.env.CLOUDFLARE_TUNNEL_TOKEN || '';

  const tunnelBlock = tunnelToken
    ? `
  teletrack-tunnel:
    image: 'cloudflare/cloudflared:2024.12.2'
    container_name: teletrack-tunnel
    restart: unless-stopped
    command: tunnel --no-autoupdate run --token \${CLOUDFLARE_TUNNEL_TOKEN}
    environment:
      - CLOUDFLARE_TUNNEL_TOKEN=${tunnelToken}
    depends_on:
      teletrack-web:
        condition: service_healthy
`
    : '';

  const compose = `services:
  teletrack-evolution-db:
    image: 'postgres:15.10-alpine'
    container_name: teletrack-evolution-db
    restart: unless-stopped
    environment:
      - POSTGRES_USER=evolution
      - POSTGRES_PASSWORD=${evoDbPassword}
      - POSTGRES_DB=evolution_db
    volumes:
      - teletrack_evolution_db_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U evolution -d evolution_db"]
      interval: 10s
      timeout: 5s
      retries: 5

  teletrack-evolution-api:
    image: 'evoapicloud/evolution-api:v2.3.7'
    container_name: teletrack-evolution-api
    restart: unless-stopped
    depends_on:
      teletrack-evolution-db:
        condition: service_healthy
    environment:
      - SERVER_URL=${publicApiUrl}
      - SERVER_PORT=8080
      - AUTHENTICATION_API_KEY=${evoApiKey}
      - DATABASE_PROVIDER=postgresql
      - DATABASE_URL=postgresql://evolution:${evoDbPassword}@teletrack-evolution-db:5432/evolution_db?schema=public
      - DATABASE_CONNECTION_URI=postgresql://evolution:${evoDbPassword}@teletrack-evolution-db:5432/evolution_db?schema=public
      - DATABASE_CLIENT_NAME=evolution_whatsapp
      - CACHE_REDIS_ENABLED=false
      - RABBITMQ_ENABLED=false
      - SQS_ENABLED=false
      - WEBHOOK_GLOBAL_ENABLED=true
      - WEBHOOK_GLOBAL_URL=http://teletrack-api:4000/api/v1/whatsapp/evolution/webhook
      - WEBHOOK_GLOBAL_HEADERS={"x-evolution-webhook-secret":"${evoWebhookSecret}"}
      - WEBHOOK_EVENTS_MESSAGES_UPSERT=true
      - WEBHOOK_EVENTS_MESSAGES_UPDATE=true
      - WEBHOOK_EVENTS_CONNECTION_UPDATE=true

  teletrack-api:
    image: '${process.env.TELETRACK_API_IMAGE || 'teletrack-api:latest'}'
    container_name: teletrack-api
    restart: unless-stopped
    depends_on:
      - teletrack-evolution-api
    environment:
      - NODE_ENV=production
      - PORT=4000
      - JWT_SECRET=${jwtSecret}
      - DATABASE_URL=${process.env.DATABASE_URL || ''}
      - PG_SSL=${process.env.PG_SSL || 'false'}
      - PG_SSL_REJECT_UNAUTHORIZED=${process.env.PG_SSL_REJECT_UNAUTHORIZED || 'true'}
      - SUPABASE_URL=${process.env.SUPABASE_URL || ''}
      - SUPABASE_ANON_KEY=${process.env.SUPABASE_ANON_KEY || ''}
      - SUPABASE_SERVICE_ROLE_KEY=${process.env.SUPABASE_SERVICE_ROLE_KEY || ''}
      - SUPABASE_RECORDINGS_BUCKET=${process.env.SUPABASE_RECORDINGS_BUCKET || 'call-recordings'}
      - SUPABASE_VISIT_PHOTOS_BUCKET=${process.env.SUPABASE_VISIT_PHOTOS_BUCKET || 'visit-photos'}
      - TWILIO_ACCOUNT_SID=${process.env.TWILIO_ACCOUNT_SID || ''}
      - TWILIO_AUTH_TOKEN=${process.env.TWILIO_AUTH_TOKEN || ''}
      - TWILIO_VERIFY_SERVICE_SID=${process.env.TWILIO_VERIFY_SERVICE_SID || ''}
      - TWILIO_WHATSAPP_FROM=${process.env.TWILIO_WHATSAPP_FROM || ''}
      - TWILIO_WHATSAPP_CONTENT_SID=${process.env.TWILIO_WHATSAPP_CONTENT_SID || ''}
      - TWILIO_FROM_NUMBER=${process.env.TWILIO_FROM_NUMBER || ''}
      - TWILIO_DEFAULT_CHANNEL=${process.env.TWILIO_DEFAULT_CHANNEL || 'whatsapp'}
      - REQUIRE_TWILIO_MFA=${process.env.REQUIRE_TWILIO_MFA || 'false'}
      - PREAPPROVED_ORG_ADMIN_EMAILS=${process.env.PREAPPROVED_ORG_ADMIN_EMAILS || ''}
      - CORS_ORIGINS=${corsOrigins}
      - PUBLIC_WEB_URL=${publicWebUrl}
      - PUBLIC_API_URL=${publicApiUrl}
      - EVOLUTION_API_URL=http://teletrack-evolution-api:8080
      - EVOLUTION_API_KEY=${evoApiKey}
      - EVOLUTION_WEBHOOK_SECRET=${evoWebhookSecret}
      - EVOLUTION_INSTANCE_NAME=${process.env.EVOLUTION_INSTANCE_NAME || 'teletrack-sales-bot'}
    volumes:
      - teletrack_api_data:/app/services/api/data
      - teletrack_api_uploads:/app/services/api/uploads
    healthcheck:
      test: ["CMD-SHELL", "node -e \\"fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\\""]
      interval: 30s
      timeout: 5s
      retries: 3

  teletrack-web:
    image: '${process.env.TELETRACK_WEB_IMAGE || 'teletrack-web:latest'}'
    container_name: teletrack-web
    restart: unless-stopped
    depends_on:
      teletrack-api:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1/health >/dev/null || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
${tunnelBlock}
volumes:
  teletrack_evolution_db_data:
    external: true
  teletrack_api_data:
    external: true
  teletrack_api_uploads:
    external: true
`;

  const payload = {
    project_uuid: projectUuid,
    environment_name: environmentName,
    server_uuid: serverUuid,
    destination_uuid: destinationUuid,
    name: 'teletrack-platform',
    description: 'TeleTrack Call Analytics & Evolution WhatsApp Gateway',
    docker_compose_raw: Buffer.from(compose).toString('base64'),
    instant_deploy: true
  };

  console.log('Sending Service creation request to Coolify API...');
  const res = await fetch(`${coolifyUrl}/api/v1/services`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${coolifyToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(payload)
  });

  console.log('HTTP Status:', res.status);
  const data = await res.json();
  if (!res.ok) {
    console.error('Coolify API error:', data.message || res.statusText);
    process.exit(1);
  }
  console.log('Coolify Service created:', { uuid: data.uuid, status: data.status });
}

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
