import { oneOr, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { ReviewPanel, type Review } from '@apps/dashboard/src/pages/item/Review.js';
import type { PendingReview } from '../diff.js';

// The toolbar's review: what Ajustar carries to ronin, or finishing the
// person's review, or starting one, with its panel under the button.
export function ReviewButton({ v, review, pending, own }: { v: ItemPage; review: Review; pending: number; own: PendingReview | null }) {
  const reviewOpen = review.p?.at === 'files';
  const rwrap = (button: React.ReactNode) => (
    <div className="actions rwrap">
      {button}
      <div className="rpanel-slot">{reviewOpen && <ReviewPanel v={v} review={review} />}</div>
    </div>
  );
  const openReview = (e: React.MouseEvent) => {
    e.stopPropagation();
    review.open('files');
  };
  const carry = v.decidable
    ? pending > 0 && (
        <span className="m dcarry">
          {oneOr(pending, 'Un comentario', `${pending} comentarios`)} para ronin: los lleva <b>Ajustar</b> <kbd>P</kbd>
        </span>
      )
    : own
      ? rwrap(
          <button className="btn-s primary frevb" aria-haspopup="dialog" aria-expanded={reviewOpen} onClick={openReview}>
            Terminar revisión <span className="rn">{pending}</span> ▾
          </button>,
        )
      : v.reviewable &&
        rwrap(
          <button className="btn-s frevb" aria-haspopup="dialog" aria-expanded={reviewOpen} onClick={openReview}>
            Revisar ▾
          </button>,
        );

  return carry || null;
}
