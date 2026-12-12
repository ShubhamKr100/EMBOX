const config: unknown = JSON.parse(process.env.SENDER_ACCOUNTS || '{}');
export const senders = new Map<string, { user: string; pass: string }>();
if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid sender configuration');
for (const [id, account] of Object.entries(config)) {
  if (!/^[\w-]+$/.test(id) || !account || typeof account.user !== 'string' ||
      !/^[\w.+-]+@ethereal\.email$/i.test(account.user) || typeof account.pass !== 'string' || !account.pass)
    throw new Error('Invalid Ethereal sender configuration');
  senders.set(id, { user: account.user, pass: account.pass });
}
if (!senders.size) throw new Error('Configure at least one Ethereal account');
