import { type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { ReviewPanel, type Review } from '@apps/dashboard/src/pages/item/Review.js';
import type { PendingReview } from '../diff.js';

// The toolbar's review: finishing the person's review, or starting one,
// with its panel under the button. Starting one, only on a draft: the rest
// are decided from the header (Aprobar, Pedir cambios), with the item's list.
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
  if (own)
    return rwrap(
      <button className="btn-s primary frevb" aria-haspopup="dialog" aria-expanded={reviewOpen} onClick={openReview}>
        Terminar revisión <span className="rn">{pending}</span> ▾
      </button>,
    );

  if (!v.draftReview) return null;

  return rwrap(
    <button className="btn-s frevb" aria-haspopup="dialog" aria-expanded={reviewOpen} onClick={openReview}>
      Revisar ▾
    </button>,
  );
}
