// Install manually as an OpenCode V2 server plugin. Only an xlab-launched
// standalone server has both this opt-in marker and its own launch credential.
export default {
  id: 'xlab.approvals',
  setup(ctx) {
    const { XLAB_EVENT_URL: url, XLAB_EVENT_TOKEN: token, XLAB_OPENCODE_STANDALONE: standalone } = process.env;
    if (standalone !== '1' || !url?.startsWith('https://') || !token) return;

    const controller = new AbortController();
    const pending = new Map();
    const types = ['permission.asked', 'permission.replied', 'form.created',
      'session.execution.succeeded', 'session.execution.failed'];
    async function post(payload) {
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3500),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error('Approval request is unavailable.');
      return response.status === 204 ? {} : response.json();
    }

    async function permission(request, key) {
      const nonce = crypto.randomUUID();
      pending.set(key, nonce);
      let identity;
      try {
        const { id: requestID, sessionID, action, resources = [] } = request;
        const native = { sessionID, requestID };
        // Derive the display description from the exact, native request.
        const command = request.metadata?.command;
        const description = `${action}: ${JSON.stringify(typeof command === 'string' ? command : resources)}`;
        const result = await post({
          event: 'permission.asked', bridge: 'request', nonce, sentAt: Date.now(), action: description,
        });
        if (!result.interactive) return;
        identity = { id: result.id, nonce };
        while (!controller.signal.aborted && pending.get(key) === nonce) {
          const requestStillPending = await ctx.permission.get(native);
          if (requestStillPending?.id !== requestID || requestStillPending.sessionID !== sessionID) return;
          const { decision } = await post({ ...identity, bridge: 'poll' });
          if (decision === 'approve' || decision === 'reject') {
            if (!controller.signal.aborted && pending.get(key) === nonce) {
              await ctx.permission.reply({ ...native, decision: decision === 'approve' ? 'once' : 'reject' });
            }
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      } catch {
        // OpenCode's own prompt remains available after bridge failures.
      } finally {
        if (pending.get(key) === nonce) pending.delete(key);
        if (identity) void post({ ...identity, bridge: 'close' }).catch(() => {});
      }
    }

    async function watch() {
      for await (const event of ctx.event.subscribe({ types, signal: controller.signal })) {
        if (event.location?.directory && event.location.directory !== ctx.location.directory) continue;
        const data = event.data;
        if (event.type === 'permission.asked' && data?.sessionID && data.id) {
          const key = JSON.stringify([data.sessionID, data.id]);
          if (!pending.has(key)) void permission(data, key);
        } else if (event.type === 'permission.replied' && data) {
          pending.delete(JSON.stringify([data.sessionID, data.requestID]));
        } else if (event.type === 'form.created') {
          void post({ event: event.type, action: data?.form?.title || 'Answer the OpenCode form in the terminal.' }).catch(() => {});
        } else {
          void post({ event: event.type }).catch(() => {});
        }
      }
    }
    void watch().catch(() => {});
    return () => controller.abort();
  },
};
