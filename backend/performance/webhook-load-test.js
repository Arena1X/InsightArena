import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import crypto from 'k6/crypto';

// Custom metrics
const webhookErrorRate = new Rate('webhook_errors');
const webhookLatency = new Trend('webhook_latency');

// Configuration
export const options = {
  stages: [
    { duration: '30s', target: 10 },   // Ramp up to 10 concurrent webhooks
    { duration: '1m', target: 50 },    // Ramp up to 50 concurrent webhooks
    { duration: '2m', target: 100 },   // Ramp up to 100 concurrent webhooks
    { duration: '2m', target: 100 },   // Stay at 100 concurrent webhooks
    { duration: '1m', target: 50 },    // Ramp down to 50 concurrent webhooks
    { duration: '30s', target: 0 },    // Ramp down to 0
  ],
  thresholds: {
    http_req_duration: ['p(95)<500'], // 95% of webhook requests must complete below 500ms
    http_req_failed: ['rate<0.05'],    // Error rate must be below 5%
    webhook_errors: ['rate<0.05'],     // Custom error rate below 5%
  },
};

const BASE_URL = __ENV.API_BASE_URL || 'http://localhost:3000';
const WEBHOOK_SECRET = __ENV.WEBHOOK_SECRET || 'test-secret-key';

// Helper function to generate webhook signature
function generateWebhookSignature(timestamp, body) {
  const message = `${timestamp}.${body}`;
  const hmac = crypto.hmac('sha256', WEBHOOK_SECRET, message);
  return hmac;
}

export default function() {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const webhookPayload = {
    match_id: Math.floor(Math.random() * 1000).toString(),
    winning_team: ['TEAM_A', 'TEAM_B', 'DRAW'][Math.floor(Math.random() * 3)],
    confidence_score: Math.floor(Math.random() * 40) + 60, // 60-100
    data_source: 'https://api.example.com/match-result',
    timestamp: new Date().toISOString(),
    metadata: {
      source: 'performance-test',
    },
  };

  const body = JSON.stringify(webhookPayload);
  const signature = generateWebhookSignature(timestamp, body);

  const headers = {
    'Content-Type': 'application/json',
    'x-webhook-signature': signature,
    'x-webhook-timestamp': timestamp,
  };

  const response = http.post(`${BASE_URL}/oracle/webhooks/match-result`, body, { headers });

  // Record metrics
  webhookLatency.add(response.timings.duration);
  webhookErrorRate.add(response.status !== 202);

  check(response, {
    'webhook accepted with 202': (r) => r.status === 202,
    'webhook response time < 500ms': (r) => r.timings.duration < 500,
  });

  sleep(0.05); // Small delay between webhook submissions
}
import { check, sleep } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';
import websocket from 'k6/x/websocket';

// Custom metrics
const wsErrorRate = new Rate('ws_errors');
const wsLatency = new Trend('ws_latency');
const wsConnections = new Counter('ws_connections');
const wsMessages = new Counter('ws_messages');

// Configuration
export const options = {
  stages: [
    { duration: '30s', target: 10 },   // Ramp up to 10 concurrent connections
    { duration: '1m', target: 50 },    // Ramp up to 50 concurrent connections
    { duration: '2m', target: 100 },   // Ramp up to 100 concurrent connections
    { duration: '2m', target: 100 },   // Stay at 100 concurrent connections
    { duration: '1m', target: 50 },    // Ramp down to 50 concurrent connections
    { duration: '30s', target: 0 },    // Ramp down to 0
  ],
  thresholds: {
    ws_errors: ['rate<0.05'],          // Error rate must be below 5%
  },
};

const WS_URL = __ENV.WS_URL || 'ws://localhost:3000';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || 'test-token';

export default function() {
  const url = `${WS_URL}/ws?token=${AUTH_TOKEN}`;
  const ws = new websocket.WebSocket(url);

  ws.onOpen(() => {
    console.log('WebSocket connection opened');
    wsConnections.add(1);
  });

  ws.onMessage((message) => {
    wsMessages.add(1);
    const data = JSON.parse(message);
    
    // Calculate latency if message has timestamp
    if (data.timestamp) {
      const latency = Date.now() - data.timestamp;
      wsLatency.add(latency);
    }
  });

  ws.onError((error) => {
    console.error('WebSocket error:', error);
    wsErrorRate.add(1);
  });

  ws.onClose(() => {
    console.log('WebSocket connection closed');
  });

  // Send messages periodically
  const sendMessageInterval = setInterval(() => {
    if (ws.readyState === websocket.OPEN) {
      const message = {
        type: 'ping',
        timestamp: Date.now(),
      };
      ws.send(JSON.stringify(message));
    }
  }, 1000);

  // Keep connection open for duration of test
  sleep(30);

  // Cleanup
  clearInterval(sendMessageInterval);
  ws.close();
}

export function teardown() {
  console.log('Teardown: WebSocket load test completed');
}
