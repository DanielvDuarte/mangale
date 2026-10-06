// Fontes de REFERÊNCIA: só servem para comparar atualização ("estamos em dia?").
// Não lemos nem guardamos capítulos delas; só o último capítulo/data que o site mostra
// publicamente na própria busca, mais um link para abrir a obra lá.
//
// Nexus Toons: a busca (GET /api/mangas?search=) é pública e devolve JSON simples. Os capítulos
// e detalhes do site exigem login e vêm cifrados — por isso NÃO são usados.

import { http, normTitle } from "../lib/config.js";

const NEXUS = "https://nexustoons.com";

const nexustoons = {
  id: "nexustoons",
  name: "Nexus Toons",

  async find(titles) {
    const wanted = new Set(titles.map(normTitle).filter((t) => t.length >= 3));
    for (const q of titles.slice(0, 3)) {
      const r = await http(`${NEXUS}/api/mangas?search=${encodeURIComponent(q)}`, { headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error(`Nexus ${r.status}`);
      const body = await r.json();
      const list = Array.isArray(body?.data) ? body.data : []; // sem resultados: `data` pode vir nulo

      for (const m of list) {
        let alts = [];
        try { alts = JSON.parse(m.alternativeTitles || "[]").map((a) => a.title); } catch { /* sem alternativos */ }
        if (![m.title, ...alts].some((t) => wanted.has(normTitle(t)))) continue;

        const nums = (m.chapters || []).map((c) => Number(c.number)).filter((n) => !isNaN(n));
        return {
          id: this.id,
          name: this.name,
          count: m.chapterCount ?? null,
          latest: nums.length ? Math.max(...nums) : null,
          latestDate: m.lastChapterAt || null,
          url: `${NEXUS}/manga/${m.slug}`,
        };
      }
    }
    return null;
  },
};

export const REFERENCES = [nexustoons];
