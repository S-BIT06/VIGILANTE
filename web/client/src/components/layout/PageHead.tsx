import React, { createContext, useContext } from 'react';
import { createPortal } from 'react-dom';

/** The shell's top-bar element that page titles and actions render into. */
export const PageHeadSlot = createContext<HTMLElement | null>(null);

/** First child is the title block; anything after it is the page's actions. */
export const PageHead: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const slot = useContext(PageHeadSlot);
  const head = <div className="page-head">{children}</div>;
  return slot ? createPortal(head, slot) : head;
};
