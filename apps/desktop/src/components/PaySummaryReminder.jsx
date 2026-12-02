import { describePendingMonths } from '../utils/paySummaryReminder';

// Dashboard banner: months whose pay summary hasn't been imported yet, so
// their hours are still the OFP's scheduled block rather than the paid block.
export default function PaySummaryReminder({ months, onImport }) {
  if (!months?.length) return null;
  const one = months.length === 1;
  return (
    <div className="card" role="status" style={{
      marginBottom: 20, padding: "14px 18px", display: "flex", gap: 14, alignItems: "center",
      flexWrap: "wrap", borderColor: "#78350f", background: "rgba(245,158,11,0.06)",
    }}>
      <div style={{ flex: "1 1 260px", fontSize: 13, color: "#e2e8f0", lineHeight: 1.5 }}>
        <strong style={{ color: "#f59e0b" }}>Pay summary not imported yet: {describePendingMonths(months)}.</strong>{" "}
        {one ? "Its hours are" : "Their hours are"} still the scheduled block times from the flight plans.
        Import the pay summary to use your actual paid block.
      </div>
      <button className="btn btn-secondary" onClick={onImport}>Import pay summary</button>
    </div>
  );
}
