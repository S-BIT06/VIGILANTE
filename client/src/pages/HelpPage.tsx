import React, { useEffect, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface HelpArticle {
  id: string;
  title: string;
  category: string;
  body: string;
}

export const HelpPage: React.FC<{ onReplayTour: () => void }> = ({ onReplayTour }) => {
  const [query, setQuery] = useState('');
  const [articles, setArticles] = useState<HelpArticle[]>([]);

  useEffect(() => {
    let active = true;
    apiRequest<{ articles: HelpArticle[] }>(
      `/api/help/search?q=${encodeURIComponent(query)}`,
    ).then((res) => {
      if (active) setArticles(res.articles);
    });
    return () => {
      active = false;
    };
  }, [query]);

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#8F703B]">
            Field Manual
          </span>
          <h1 className="font-display mt-1 text-2xl tracking-[0.14em] text-[#F5F2EB]">Help</h1>
        </div>
        <button
          type="button"
          onClick={onReplayTour}
          className="obsidian-btn flex items-center gap-2 px-4 py-2 text-xs uppercase tracking-[0.14em]"
        >
          <Sparkles className="h-3.5 w-3.5 text-[#D4A24C]" /> Start guided tour
        </button>
      </div>

      <div className="relative mb-6">
        <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8F703B]" />
        <input
          type="search"
          aria-label="Search help articles"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search GitHub OAuth, SonarQube, Developer Mode, safety rules…"
          className="w-full border border-[#22201C] bg-[#09090B] py-3 pl-10 pr-4 text-sm text-[#F5F2EB] focus:border-[#D4A24C] focus:outline-none"
        />
      </div>

      <div className="space-y-4">
        {articles.length === 0 ? (
          <p className="text-sm text-[#9A968E]">No help articles matched "{query}".</p>
        ) : (
          articles.map((art) => (
            <article key={art.id} className="hud-panel chamfer-sm p-5">
              <span className="font-mono-tabular text-[10px] uppercase tracking-widest text-[#D4A24C]">
                {art.category}
              </span>
              <h2 className="font-heading mt-1 text-base font-semibold text-[#F5F2EB]">
                {art.title}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[#9A968E]">{art.body}</p>
            </article>
          ))
        )}
      </div>
    </div>
  );
};
