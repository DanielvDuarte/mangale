// Caches em memória (sem dependências).
// - ttlCache: guarda resultados por um tempo, junta chamadas simultâneas iguais numa só e,
//   se a fonte falhar, devolve o valor antigo em vez de erro (stale-if-error).
// - byteLru: guarda imagens até um limite de bytes, descartando as menos usadas.

export function ttlCache({ ttlMs, max = 500 }) {
  const store = new Map();    // chave -> { value, exp }
  const inflight = new Map(); // chave -> Promise em andamento

  // `stale: false` desliga o "fonte fora do ar: serve o que já tinha" (quem chama decide o que fazer; veja peek)
  function get(key, loader, { stale = true } = {}) {
    const hit = store.get(key);
    if (hit && hit.exp > Date.now()) return Promise.resolve(hit.value);
    if (inflight.has(key)) return inflight.get(key);

    const p = (async () => {
      try {
        const value = await loader();
        store.delete(key);
        store.set(key, { value, exp: Date.now() + ttlMs });
        while (store.size > max) store.delete(store.keys().next().value); // descarta o mais antigo
        return value;
      } catch (e) {
        if (hit && stale) return hit.value; // fonte fora do ar: serve o que já tinha
        throw e;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  }

  // Esquece uma chave (usado no "Atualizar": o próximo get busca de novo na fonte).
  // Não apaga o valor antigo à força: se a busca nova falhar, o stale-if-error ainda o serve.
  function del(key) {
    const hit = store.get(key);
    if (hit) hit.exp = 0;
  }

  // Só espia o valor guardado (mesmo expirado), sem buscar nada nem alterar o cache.
  const peek = (key) => store.get(key)?.value;

  return { get, del, peek };
}

export function byteLru(maxBytes, maxItemBytes = 6 * 1024 * 1024) {
  const store = new Map(); // ordem de inserção = ordem de uso (mais antigo primeiro)
  let bytes = 0;

  return {
    get(key) {
      const v = store.get(key);
      if (!v) return null;
      store.delete(key); store.set(key, v); // marca como recém-usado
      return v;
    },
    set(key, value) {
      const size = value.buf.length;
      if (size > maxItemBytes) return;
      const old = store.get(key);
      if (old) { bytes -= old.buf.length; store.delete(key); }
      store.set(key, value); bytes += size;
      while (bytes > maxBytes && store.size) {
        const [k, v] = store.entries().next().value;
        store.delete(k); bytes -= v.buf.length;
      }
    },
  };
}
