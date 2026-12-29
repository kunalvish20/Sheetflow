// Links made by the admin for one employee: #/join?code=…&type=invite. The code is used only when the person presses the button.
export function readJoin(hash) {
  const params = new URLSearchParams(/^#\/join\?(.*)$/.exec(String(hash || ''))?.[1] || '');
  const code = params.get('code'), type = params.get('type');
  return code && ['invite', 'recovery'].includes(type) ? {code, type} : null;
}
// Invitation and recovery emails return with the link type in the URL hash.
// Read it before the Supabase client starts, because the client clears the hash.
export function readAuthLink(hash) {
  const params = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  return {
    needsPassword: params.has('access_token') && ['invite', 'recovery'].includes(params.get('type')),
    error: params.get('error_description') || ''
  };
}
