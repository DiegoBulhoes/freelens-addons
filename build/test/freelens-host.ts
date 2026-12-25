import { createElement } from "react";

export interface HostChart {
  data: {
    datasets: {
      id: string;
      label: string;
      borderColor: string;
      data: { x: number; y: number | null }[];
      type?: string;
      pointRadius: number | ((context: object) => number);
    }[];
  };
  options: {
    scales: { y: { ticks: { callback(value: number): string } } };
    plugins: { tooltip: { mode: string; callbacks: { label(item: object): string } } };
  };
  minTime?: number;
  maxTime?: number;
}

/** The props the card last gave the host's chart, which draws on a canvas jsdom does not have. */
export const drawn: { chart?: HostChart } = {};

export const Renderer = {
  Component: {
    BarChart: (props: HostChart) => {
      drawn.chart = props;
      return createElement("canvas");
    },
  },
  Theme: { activeTheme: { get: () => ({ colors: { chartCapacityColor: "capacity" } }) } },
};
