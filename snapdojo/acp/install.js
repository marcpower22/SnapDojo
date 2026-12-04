#!/usr/bin/env node
// Registers the SnapDojo teacher agent with JetBrains Air / AI Assistant (~/.jetbrains/acp.json)
// and creates ~/.snapdojo/agent.json for its settings. Safe to run again: it merges, and never overwrites settings.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const NAME = 'AulaHack Teacher';
const acpFile = path.join(os.homedir(), '.jetbrains', 'acp.json');
const cfgDir = process.env.SNAPDOJO_HOME || path.join(os.homedir(), '.snapdojo');
const cfgFile = path.join(cfgDir, 'agent.json');

// 1. the IDE entry: absolute paths, no secrets
let acp = { agent_servers: {} };
if (fs.existsSync(acpFile)) {
  try { acp = JSON.parse(fs.readFileSync(acpFile, 'utf8')); }
  catch (e) { console.error(`${acpFile} is not valid JSON (${e.message}). Fix it first.`); process.exit(1); }
  fs.copyFileSync(acpFile, `${acpFile}.bak`);
}
acp.agent_servers = acp.agent_servers || {};
delete acp.agent_servers['SnapDojo Teacher']; // its name before the public rename
acp.agent_servers[NAME] = { command: process.execPath, args: [path.join(__dirname, 'snapdojo-agent.js')] };
fs.mkdirSync(path.dirname(acpFile), { recursive: true });
fs.writeFileSync(acpFile, JSON.stringify(acp, null, 2) + '\n');
console.log(`✔ Registered "${NAME}" in ${acpFile}${fs.existsSync(`${acpFile}.bak`) ? ' (previous version saved as acp.json.bak)' : ''}`);

// 2. the agent's settings, private to this user
if (!fs.existsSync(cfgFile)) {
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(cfgFile, JSON.stringify({
    snapdojo_url: 'http://localhost:3000',
    snapdojo_email: 'your-teacher-login@example.com',
    snapdojo_password: '',
    openai_api_key: '',
    openai_model: 'gpt-4.1-mini',
  }, null, 2) + '\n', { mode: 0o600 });
  console.log(`✔ Created ${cfgFile}: fill in your AulaHack teacher login and OpenAI key.`);
} else {
  console.log(`• ${cfgFile} already exists (left unchanged).`);
}
console.log('Restart the IDE, then pick "AulaHack Teacher" in the AI chat / Air agent picker.');
