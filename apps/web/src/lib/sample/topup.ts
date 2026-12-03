// Rupee amounts on the sample pages.

const RUPEES = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

/** "₹1,00,000". */
export const formatRupees = (rupees: number) => RUPEES.format(rupees);
