import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { useNightFeed } from '../../lib/NightFeed';
import { plainPrTitle, shortDate, statusLabel } from '../../lib/nightShift';

const PAGES: Array<[string, string]> = [
  ['Dashboard', '/dashboard'],
  ['Start night shift', '/night-shifts/new'],
  ['Night shifts', '/night-shifts'],
  ['Pull requests', '/pull-requests'],
  ['Workflow', '/workflow'],
  ['Morning brief', '/reports'],
  ['Repositories', '/repositories'],
  ['Pre-scan', '/prescan'],
  ['Setup', '/setup'],
  ['Developer mode', '/developer-mode'],
  ['Settings', '/settings'],
  ['Help', '/help'],
];

/** Jump to any page, file, pull request or past night. Opens with Ctrl+K or Cmd+K. */
export const QuickFind: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { data } = useNightFeed();
  const navigate = useNavigate();
  const ref = useRef<HTMLDialogElement | null>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      setQuery('');
      setIndex(0);
      el.showModal();
    } else if (!open && el.open) el.close();
  }, [open]);

  const all = useMemo(() => {
    const items = PAGES.map(([label, to]) => ({ key: to, label, kind: 'Page', to }));
    const latest = data?.shifts[0];
    if (data && latest) {
      for (const t of data.latestDetail?.tasks ?? []) {
        items.push({ key: t.id, label: t.filePath, kind: statusLabel(t.status), to: `/night-shifts/${latest.id}/tasks/${t.id}` });
      }
      for (const p of data.prs) {
        items.push({ key: p.id, label: plainPrTitle(p.title), kind: `Pull request, ${statusLabel(p.status).toLowerCase()}`, to: `/pull-requests#${p.id}` });
      }
      for (const s of data.shifts) {
        items.push({ key: s.id, label: `${shortDate(s.startedAt)}, ${s.repoFullName}`, kind: 'Night', to: `/night-shifts/${s.id}` });
      }
    }
    return items;
  }, [data]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = (words.length ? all.filter((i) => words.every((w) => `${i.label} ${i.kind}`.toLowerCase().includes(w))) : all.slice(0, PAGES.length)).slice(0, 12);
  const at = Math.min(index, Math.max(0, hits.length - 1));

  const go = (to: string) => {
    onClose();
    navigate(to);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') setIndex(Math.min(at + 1, hits.length - 1));
    else if (e.key === 'ArrowUp') setIndex(Math.max(at - 1, 0));
    else if (e.key === 'Enter' && hits[at]) go(hits[at].to);
    else return;
    e.preventDefault();
  };

  return (
    <dialog ref={ref} className="find" aria-label="Quick search" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="find-box">
        <Search className="h-5 w-5 text-mute" aria-hidden="true" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="find-list"
          aria-activedescendant={hits[at] ? `find-${at}` : undefined}
          aria-label="Search pages, files, pull requests and nights"
          placeholder="Search pages, files and pull requests"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {hits.length === 0 ? (
        <p>Nothing matches “{query}”. Try a file name or a page.</p>
      ) : (
        <ul id="find-list" role="listbox" aria-label="Results">
          {hits.map((h, i) => (
            <li key={h.key} id={`find-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setIndex(i)} onClick={() => go(h.to)}>
              <span>{h.label}</span>
              <span>{h.kind}</span>
            </li>
          ))}
        </ul>
      )}
    </dialog>
  );
};
