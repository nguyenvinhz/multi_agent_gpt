export function tokenFixture(payload: object): string { return `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.fixture`; }
export function authFixture(user = 'user1', workspace = 'workspace1', refresh = 'fake-refresh'): string {
  return JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: {
    id_token: tokenFixture({ sub: user, email: `${user}@example.test`, 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }),
    access_token: tokenFixture({ sub: user }), refresh_token: refresh, account_id: workspace
  } });
}
