import React, { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([BarChart, CustomChart, LineChart, ScatterChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, CanvasRenderer]);

/** 簡單的 ECharts 外框：給 AI 問答的回答畫圖（提示框跟著游標） */
export const EChart: React.FC<{ option: echarts.EChartsCoreOption; height: number }> = ({ option, height }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const ch = echarts.init(ref.current);
    ch.setOption(option);
    const ro = new ResizeObserver(() => ch.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      ch.dispose();
    };
  }, [option]);
  return <div ref={ref} style={{ height, width: '100%' }} />;
};
