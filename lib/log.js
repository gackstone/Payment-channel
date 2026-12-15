'use strict';

const fs = require('fs');
const path = require('path');

const LOGFILE = path.join(process.cwd(), 'charge-attempts.log');

function logChargeAttempt(captureId, provider, outcome, processorRef) {
  const entry = {
    timestamp: new Date().toISOString(),
    captureId,
    provider,
    outcome,
    processorRef: processorRef || ''
  };
  const line = JSON.stringify(entry) + '\n';
  fs.appendFileSync(LOGFILE, line);
}

module.exports = { logChargeAttempt };
