'use strict';

/**
 * Provision or promote an administrator in Supabase Auth + public.admin_users.
 * Usage:
 *   node scripts/create-admin.js <email> <password>
 * Or via environment variables:
 *   ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/create-admin.js
 */

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile) && process.loadEnvFile) {
  process.loadEnvFile(envFile);
}

const config = require('../config');
const { createClient } = require('../supabase/client');

async function main() {
  const email = String(process.argv[2] || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.argv[3] || process.env.ADMIN_PASSWORD || '');

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    console.error('Usage: node scripts/create-admin.js <valid-email> <password>');
    process.exit(1);
  }
  if (password.length < 10) {
    console.error('Password must be at least 10 characters.');
    process.exit(1);
  }
  if (!config.supabase) {
    console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.');
    process.exit(1);
  }

  const client = createClient(config);
  const baseUrl = config.supabaseUrl.replace(/\/+$/, '');

  // Check if user already exists in Supabase Auth
  const listRes = await fetch(`${baseUrl}/auth/v1/admin/users?page=1&per_page=200`, {
    headers: {
      apikey: config.supabaseKey,
      Authorization: `Bearer ${config.supabaseKey}`
    }
  });
  if (!listRes.ok) {
    throw new Error(`Failed to list Supabase Auth users: ${listRes.status}`);
  }
  const listData = await listRes.json();
  let user = (listData.users || []).find((u) => String(u.email || '').toLowerCase() === email);

  if (!user) {
    const createRes = await fetch(`${baseUrl}/auth/v1/admin/users`, {
      method: 'POST',
      headers: {
        apikey: config.supabaseKey,
        Authorization: `Bearer ${config.supabaseKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        app_metadata: { role: 'admin' }
      })
    });
    const created = await createRes.json().catch(() => ({}));
    if (!createRes.ok || !created.id) {
      throw new Error(`Failed to create Supabase Auth admin user: ${created.msg || created.message || createRes.status}`);
    }
    user = created;
    console.log('Created Supabase Auth user:', user.id, email);
  } else {
    const updateRes = await fetch(`${baseUrl}/auth/v1/admin/users/${user.id}`, {
      method: 'PUT',
      headers: {
        apikey: config.supabaseKey,
        Authorization: `Bearer ${config.supabaseKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        password,
        email_confirm: true,
        app_metadata: { ...(user.app_metadata || {}), role: 'admin' }
      })
    });
    if (!updateRes.ok) {
      throw new Error(`Failed to update Supabase Auth user: ${updateRes.status}`);
    }
    console.log('Updated existing Supabase Auth user:', user.id, email);
  }

  const existing = await client.select('admin_users', `user_id=eq.${encodeURIComponent(user.id)}`);
  if (existing && existing.length) {
    await client.patch('admin_users', `user_id=eq.${encodeURIComponent(user.id)}`, {
      email,
      role: 'admin',
      active: true
    });
  } else {
    await client.insert('admin_users', {
      user_id: user.id,
      email,
      role: 'admin',
      active: true
    });
  }
  console.log('Admin authorization granted in public.admin_users for', email);
}

main().catch((err) => {
  console.error('Failed to provision admin:', err.message);
  process.exit(1);
});
