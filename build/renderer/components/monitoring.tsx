import { type ReactNode, useRef, useState } from "react";
import type { CardFact } from "../api/performance/samples";
import { databaseNoun, issueWeight, monitoringSection } from "./performance-options";
import { StatCard, type Tone } from "./stat-card";

export interface MonitorCard {
  key: string;
  namespace: string;
  name: string;
  state: { label: string; tone: Tone; reason: string };
  primary?: string;
  readiness?: { ready: number; expected: number };
  facts: CardFact[];
  issues: { category: string; reason: string; target?: string }[];
}

export type MonitorFilter = [id: string, label: string, tone?: Tone];

const RANK: Record<Tone, number> = { critical: 0, warning: 1, info: 2, ok: 3 };

function Missing({ why }: { why?: string }) {
  return (
    <span className="__ADDON_PREFIX__-muted" title={why}>
      —
    </span>
  );
}

function Fact({ fact, open }: { fact?: CardFact; open: (target: string) => void }) {
  if (!fact?.items.length) return <Missing why={fact?.missing} />;

  return fact.items.map(({ text, tone, title, target }, index) => (
    <span
      key={`${target}/${text}`}
      className={tone && `__ADDON_PREFIX__-text--${tone}`}
      title={title}
    >
      {index > 0 && ", "}
      {target ? (
        <button
          type="button"
          className={`__ADDON_PREFIX__-link${tone ? ` __ADDON_PREFIX__-text--${tone}` : ""}`}
          data-target={target}
          onClick={(event) => {
            event.stopPropagation();
            open(target);
          }}
        >
          {text}
        </button>
      ) : (
        text
      )}
    </span>
  ));
}

/** The numbers, what needs attention (`children`), and every database in one table. */
export function Monitoring({
  cards,
  filters,
  open,
  tiles,
  tilesSection,
  children,
}: {
  cards: MonitorCard[];
  filters: MonitorFilter[];
  open: (card: MonitorCard, target?: string) => void;
  /** The extension's own cards. Without them the lists are not read yet, so no number shows. */
  tiles?: ReactNode;
  tilesSection: string;
  children: ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const table = useRef<HTMLElement>(null);
  const ordered = [...cards].sort(
    (a, b) =>
      RANK[a.state.tone] - RANK[b.state.tone] ||
      b.issues.length - a.issues.length ||
      a.name.localeCompare(b.name),
  );
  const read = ordered.flatMap(({ readiness }) => readiness ?? []);
  const ready = read.reduce((sum, item) => sum + item.ready, 0);
  const expected = read.reduce((sum, item) => sum + item.expected, 0);
  const weight = ({ readiness, issues }: MonitorCard, id: string) =>
    id === "ready"
      ? Number(readiness !== undefined && readiness.ready < readiness.expected)
      : issueWeight(issues, id);
  const narrow = (id: string) => {
    setFilter(filter === id ? "" : id);
    table.current?.scrollIntoView({ block: "start" });
  };
  const shown = ordered.filter((card) => !filter || weight(card, filter));
  const columns = [...new Set(ordered.flatMap(({ facts }) => facts.map(({ label }) => label)))];
  const hasPrimary = ordered.some(({ primary }) => primary);

  return (
    <>
      {tiles && (
        <div className="__ADDON_PREFIX__-cards" data-section={tilesSection}>
          {tiles}
          {filters.map(([id, label, tone]) =>
            id === "ready" ? (
              <StatCard
                key={id}
                value={`${ready} of ${expected}`}
                label={label}
                tone={ready < expected ? tone : undefined}
                title={`Shows only those missing an instance under ${databaseNoun}`}
                onOpen={() => narrow(id)}
              />
            ) : (
              <StatCard
                key={id}
                value={ordered.reduce((count, card) => count + weight(card, id), 0)}
                label={label}
                tone={tone}
                title={`Shows only those under ${databaseNoun}`}
                onOpen={() => narrow(id)}
              />
            ),
          )}
        </div>
      )}
      {children}
      <section className="__ADDON_PREFIX__-section" data-section={monitoringSection} ref={table}>
        <div className="__ADDON_PREFIX__-section__bar">
          <h2 className="__ADDON_PREFIX__-section__title">{databaseNoun}</h2>
          {filter && (
            <button
              type="button"
              className="__ADDON_PREFIX__-button"
              title="Shows them all again"
              onClick={() => setFilter("")}
            >
              Clear filter ({filters.find(([id]) => id === filter)?.[1]})
            </button>
          )}
        </div>
        {shown.length === 0 ? (
          <p className="__ADDON_PREFIX__-section__note">{filter ? "None of those." : "—"}</p>
        ) : (
          <table className="__ADDON_PREFIX__-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>State</th>
                {hasPrimary && <th>Primary</th>}
                <th>Ready</th>
                {columns.map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((card) => (
                <tr
                  key={card.key}
                  className="__ADDON_PREFIX__-table__row--clickable"
                  title={`Opens the metrics of ${card.name}`}
                  onClick={() => open(card)}
                >
                  <td>
                    <button type="button" className="__ADDON_PREFIX__-link">
                      {card.name}
                    </button>{" "}
                    <span className="__ADDON_PREFIX__-muted">· {card.namespace}</span>
                  </td>
                  <td className="__ADDON_PREFIX__-table__shrink">
                    <span
                      className={`__ADDON_PREFIX__-status __ADDON_PREFIX__-status--${card.state.tone}`}
                      title={card.state.reason}
                    >
                      {card.state.label}
                    </span>
                  </td>
                  {hasPrimary && <td>{card.primary ?? <Missing why="No primary is known." />}</td>}
                  <td className="__ADDON_PREFIX__-table__shrink">
                    {card.readiness ? (
                      `${card.readiness.ready}/${card.readiness.expected}`
                    ) : (
                      <Missing why="Its pods are stopped, or not read." />
                    )}
                  </td>
                  {columns.map((label) => (
                    <td key={label}>
                      <Fact
                        fact={card.facts.find((item) => item.label === label)}
                        open={(target) => open(card, target)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
