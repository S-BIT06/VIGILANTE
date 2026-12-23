import React, { useEffect, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { Wave } from '../components/ui/Motion';
import { PageHead } from '../components/layout/PageHead';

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
    <div className="page">
      <PageHead>
        <div>
          <h1 className="page-title"><Wave>Help</Wave></h1>
        </div>
        <button
          type="button"
          onClick={onReplayTour}
          className="btn btn-quiet"
        >
          <Sparkles className="h-3.5 w-3.5 text-brand-hi" /> Start guided tour
        </button>
      </PageHead>

      <div className="relative mb-6">
        <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-mute" />
        <input
          type="search"
          aria-label="Search help articles"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search help"
          className="w-full border border-line bg-well py-3 pl-10 pr-4 text-sm text-ink focus:border-brand focus:outline-none rounded-xl"
        />
      </div>

      <div className="space-y-4">
        {articles.length === 0 ? (
          <p className="text-sm text-mute">No help articles matched "{query}".</p>
        ) : (
          articles.map((art) => (
            <article key={art.id} className="card p-5">
              <span className="text-xs text-brand-hi">
                {art.category}
              </span>
              <h2 className="mt-1 text-base font-semibold text-ink">
                {art.title}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-mute">{art.body}</p>
            </article>
          ))
        )}
      </div>
    </div>
  );
};
