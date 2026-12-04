import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MegaAvatar } from "./MegaAvatar";
import type { MegaRoomIdentity } from "./megaIdentityModel";

type Proposal = {
  id: string;
  proposer: string;
  words: readonly string[];
  yes: number;
  required: number;
  can_vote: boolean;
};

export function MegaProposalCard({ proposal, proposer, voting, onVote, boardRef, canCancel, cancelling, cancelError, onCancelProposal }: {
  proposal: Proposal;
  proposer?: MegaRoomIdentity | null;
  voting: boolean;
  onVote: (approve: boolean) => void;
  boardRef?: RefObject<HTMLElement | null>;
  canCancel?: boolean;
  cancelling?: boolean;
  cancelError?: string;
  onCancelProposal?: () => void;
}) {
  const titleId = `proposal-title-${proposal.id}`;
  const [minimized, setMinimized] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const waiting = useRef<HTMLElement>(null);
  const dismiss = useRef(false);
  const reopen = useRef<HTMLButtonElement>(null);
  const interactive = proposal.can_vote || (canCancel && !!onCancelProposal);
  const modalActive = interactive && !minimized;

  // Only a new votable proposal or an explicit reopen moves focus. Polling
  // approval counts and updating the avatar don't restart the dialog.
  useLayoutEffect(() => {
    const node = modal.current;
    if (!modalActive || !node) {
      if (dismiss.current) {
        dismiss.current = false;
        reopen.current?.focus();
      }
      return;
    }
    const previous = document.activeElement;
    node.showModal();
    node.focus();
    return () => {
      const hadFocus = node.contains(document.activeElement) || document.activeElement === document.body;
      if (node.open) node.close();
      if (hadFocus && !dismiss.current && previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [modalActive]);

  useLayoutEffect(() => {
    const board = boardRef?.current;
    const card = modal.current ?? waiting.current;
    if (!board || !card || minimized) return;
    function align() {
      if (!board || !card) return;
      const r = board.getBoundingClientRect();
      const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight;
      if (!w || !h || !r.width || !r.height) return;
      // Board center whenever it fits, with a small viewport safety margin.
      const halfW = Math.min(w / 2, card.offsetWidth / 2 + 12);
      const halfH = Math.min(h / 2, card.offsetHeight / 2 + 12);
      card.style.setProperty("--proposal-x", Math.max(halfW, Math.min(w - halfW, r.left + r.width / 2)) + "px");
      card.style.setProperty("--proposal-y", Math.max(halfH, Math.min(h - halfH, r.top + r.height / 2)) + "px");
    }
    align();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(align);
    resize?.observe(board);
    resize?.observe(card);
    window.addEventListener("resize", align);
    window.addEventListener("scroll", align, { capture:true, passive:true });
    document.addEventListener("fullscreenchange", align);
    return () => {
      resize?.disconnect();
      window.removeEventListener("resize", align);
      window.removeEventListener("scroll", align, true);
      document.removeEventListener("fullscreenchange", align);
    };
  }, [boardRef, minimized, modalActive]);

  function minimize() {
    dismiss.current = true;
    setMinimized(true);
  }

  if (minimized) return (
    <button type="button" className="pill mega-proposal-reopen" ref={reopen}
      aria-haspopup={interactive ? "dialog" : undefined}
      onClick={() => setMinimized(false)}>Show proposal</button>
  );

  const details = <>
    <button type="button" className="mega-proposal-card__minimize" aria-label="Hide proposal" disabled={cancelling} onClick={minimize}>×</button>
    <div className="mega-proposal-card__author">
      <MegaAvatar identity={proposer} fallbackName={proposal.proposer} />
      <h2 id={titleId}><bdi>{proposer?.name || proposal.proposer || "Guest"}</bdi> is proposing</h2>
    </div>
    <ul>{proposal.words.map((word) => <li key={word}>{word}</li>)}</ul>
    <p aria-live="polite">{proposal.yes} of {proposal.required} approvals</p>
    {canCancel && <p aria-live="polite">{cancelling ? "Cancelling proposal…" : "Waiting for votes"}</p>}
    {cancelError && <p role="alert">{cancelError}</p>}
  </>;
  return interactive ? (
    <dialog ref={modal} tabIndex={-1} className="proposal mega-proposal-card" aria-labelledby={titleId}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); if (!cancelling) minimize(); }}>
      {details}
      {canCancel && onCancelProposal ? (
        <div className="proposal-actions">
          <button type="button" className="pill" onClick={onCancelProposal} disabled={cancelling}>
            {cancelling ? "Cancelling…" : "Cancel proposal"}
          </button>
        </div>
      ) : proposal.can_vote && (
        <div className="proposal-actions">
          <button type="button" className="pill" onClick={() => onVote(false)} disabled={voting}>Reject</button>
          <button type="button" className="pill go" onClick={() => onVote(true)} disabled={voting}>Approve</button>
        </div>
      )}
    </dialog>
  ) : (
    <aside ref={waiting} className="proposal mega-proposal-card" role="region" aria-labelledby={titleId}>{details}</aside>
  );
}
