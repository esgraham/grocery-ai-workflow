const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function repeatableSingleItemCoupon(offer, now) {
  if (offer.clipped !== true) return "Must be clipped by you before purchase; not deducted.";
  if (!/^Save \$\d+\.\d{2} on .+/.test(offer.title)) return "Not a verified dollar-off item coupon; not deducted.";
  // Only this observed, complete 5X-event template has verified one-package terms.
  const match = /^When You Buy ONE \(1\) [^.]+\. Download and redeem the coupon from ([A-Za-z]+) (\d{1,2})-([A-Za-z]+) (\d{1,2}) only\. Use up to (\d+) times per transaction in unlimited transactions, while supplies last\. Limit of one coupon per household\. Digital Coupons and paper coupons may not be combined on the purchase of a single item\. Specially marked items, such as Clearance or Manager['’]s Specials may not be eligible for Digital Coupons\.$/.exec(offer.terms);
  if (!match || Number(match[5]) < 1) return "Quantity, channel, redemption or stacking conditions need review; not deducted.";
  const startMonth = months.indexOf(match[1]);
  const endMonth = months.indexOf(match[3]);
  if (startMonth < 0 || endMonth < 0) return "Unverified redemption dates; not deducted.";
  let startYear = now.getUTCFullYear();
  let endYear = startYear;
  if (endMonth < startMonth) {
    if (now.getUTCMonth() <= endMonth) startYear--;
    else endYear++;
  }
  const start = new Date(Date.UTC(startYear, startMonth, Number(match[2])));
  const end = new Date(Date.UTC(endYear, endMonth, Number(match[4])));
  const expiration = /^Exp\. ([A-Za-z]+)\.? (\d{1,2})$/.exec(offer.expiration || "");
  if (start.getUTCMonth() !== startMonth || end.getUTCMonth() !== endMonth ||
      !expiration || expiration[1] !== months[endMonth].slice(0, 3) || Number(expiration[2]) !== Number(match[4]) ||
      now < new Date(start.getTime() + 86400000) || now >= end) {
    return "Outside the verified full-day redemption window (boundary days require review); not deducted.";
  }
  return null;
}

export function productPricing(product, now = new Date()) {
  const prices = [product.price, product.promoPrice].filter(positive);
  if (!prices.length) return null;
  const priceBeforeCoupons = Math.min(...prices);
  const regularPrice = positive(product.originalPrice) ? product.originalPrice : positive(product.price) ? product.price : null;
  const coverage = product.couponOffers;
  const couponOffers = (coverage?.offers || []).map(offer => {
    let condition = repeatableSingleItemCoupon(offer, now);
    if (!condition && (coverage.status !== "checked" || coverage.productId !== product.productId ||
        !Number.isFinite(Date.parse(coverage.checkedAt)) || Math.abs(now - new Date(coverage.checkedAt)) > 300000 ||
        coverage.displayedPrice !== priceBeforeCoupons || coverage.specialPrice !== false ||
        (product.priceBasis && product.priceBasis !== "package"))) {
      condition = "Fresh exact-product price/eligibility could not be verified; not deducted.";
    }
    const amount = Number(/^Save \$([\d.]+) on /.exec(offer.title)?.[1]);
    if (!condition && (!positive(amount) || amount >= priceBeforeCoupons)) condition = "Discount amount requires review; not deducted.";
    return { ...offer, condition, amount: condition ? null : amount };
  });
  const eligible = couponOffers.filter(offer => offer.amount !== null).sort((a, b) => b.amount - a.amount);
  const appliedCoupon = eligible[0] || null;
  return {
    regularPrice, priceBeforeCoupons,
    price: appliedCoupon ? Math.round((priceBeforeCoupons - appliedCoupon.amount) * 100) / 100 : priceBeforeCoupons,
    saleSavings: positive(regularPrice) && regularPrice > priceBeforeCoupons
      ? Math.round((regularPrice - priceBeforeCoupons) * 100) / 100 : 0,
    appliedCoupon,
    couponOffers,
    couponStatus: coverage?.status || "not_checked",
    couponCoverage: coverage?.coverage || coverage?.reason || "Coupon coverage has not been verified.",
  };
}

export function pricingNotes(pricing) {
  const notes = [];
  if (pricing.saleSavings) notes.push(`Sale: $${pricing.priceBeforeCoupons.toFixed(2)} (regular $${pricing.regularPrice.toFixed(2)}; save $${pricing.saleSavings.toFixed(2)}).`);
  if (pricing.appliedCoupon) notes.push(`Applied clipped coupon: ${pricing.appliedCoupon.title}; -$${pricing.appliedCoupon.amount.toFixed(2)}. ${pricing.appliedCoupon.expiration}. One package, one coupon; verify at checkout.`);
  notes.push(`Coupons: ${pricing.couponStatus}. ${pricing.couponCoverage}`);
  for (const offer of pricing.couponOffers) {
    notes.push(`${offer.clipped ? "Clipped" : "Not clipped"}: ${offer.title}; ${offer.expiration}. ${offer.condition || (offer.id === pricing.appliedCoupon?.id ? "Included in price." : "Not stacked with the selected coupon.")} Terms: ${offer.terms} ${offer.url}`);
  }
  return notes;
}
