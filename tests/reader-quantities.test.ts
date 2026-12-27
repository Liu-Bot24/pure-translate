import { describe, expect, it } from 'vitest';
import { changedQuantities } from '../src/lib/text-filter';
import { sameMarkers } from '../src/lib/markup';

describe('quantity checks for marked page text', () => {
  it.each([
    ['10-200 items', '10至200项'],
    ['1-100', '1 到 100'],
    ['50-500', '50–500'],
    ['From 100-200', '100 到 200'],
    ['Part 2 100 questions', '第2部分 100道题'],
    ['1.500 kg', '1.5 公斤'],
    ['$2.500 million', '250万美元'],
    ['1.234 km', '1.234公里'],
    ['3 pm', '下午3点'],
    ['3:00 PM', '下午3:00'],
    ['12 am', '凌晨零点'],
    ['12:30 PM', '中午12点30分'],
    ['6:05 p.m.', '下午6点05分'],
    ['March 1', '3月1日'],
    ['July 2025', '2025年7月'],
    ['Sept. 5, 2025', '2025年9月5日'],
    ['2025.03.01', '2025年3月1日'],
    ['2025-03-01', 'March 1, 2025'],
    ['2026年12月28日', 'December 28, 2026'],
    ['Q1 2025', '2025年第一季度'],
    ['¥500', '￥500'],
    ['US$12.50', '12.5 美元'],
    ['$1.5M', '150万美元'],
    ['100K users', '10万用户'],
    ['2B visits', '20亿次访问'],
    ['90 minutes', '1小时30分钟'],
    ['1.5 hours', '1小时30分钟'],
    ['In 2026 we spent 2 days.', '在2026年待了两天。'],
    ['2 days in 2026', '2026年共兩天'],
    ['2026年工作2天', 'two days in 2026'],
    ['12,345.60', '12 345,60'], ['1 234,50', '1,234.50'], ['3 PM', '15時'],
    ['Thousands 1,234,567', '总共1 234 567'],
    ['1,000', '1.000'],
    ['Cost $12.50', '费用 12.5 美元'],
    ['Price 1,50 €', '价格 €1.50'],
    ['25%', '百分之二十五'],
    ['negative −5', '负5'], ['At 3:00', '3点'], ['5 March', '3月5日'], ['2026-12', '2026年12月'],
    ['2 hours', '2h'], ['2 hours', '2 小时'], ['2 hours', '2時間'], ['1 hour', '1 个小时'],
    ['2 days', 'dos días'], ['3 days', 'trois jours'], ['2K users', '2千人'], ['100 KB', '100 千字节'],
    ['5000', '5 000'], ['£100', '100英镑'], ['¥10', '10元'], ['10 dollars', '10 dólares'],
  ])('allows equivalent values %s / %s', (source, target) => {
    expect(changedQuantities(source, target, true)).toBe(false);
  });

  it.each([
    ['3 pm', '15'], ['1.234%', '1234%'], ['1.234 km', '1234公里'], ['1.500 kg', '1500公斤'],
    ['2.500 million', '2500000000'], ['1234 km', '1.234公里'],
    ['10-200 items', '10200件'], ['1-100', '1100'], ['100-200', '100200'],
    ['Part 2 100 questions', '2100 道题'], ['10-200', '10至201'], ['-30', '30'],
    ['July 2025', '2025年8月'], ['March 1', '4月1日'], ['3 pm', '上午3点'],
    ['3:05 pm', '下午3点50分'], ['90 minutes', '1小时31分钟'],
    ['2 days in 2026', '2026年三天'], ['3 days in 2026', '2025年三天'],
    ['twice in 2026', '两次'], ['26 tickets', '余票'], ['20%', '20'], ['20%', '百分之三十'],
    ['¥500', '$500'], ['20 USD', '30美元'], ['$35', '35'], ['€10', '10美元'],
    ['2.0 million', '20万'], ['1.5M', '150000'], ['100K', '1万'],
    ['0.500', '500'], ['version 1.10', '版本 1.1'], ['build 1.2.3', '版本 1.2.4'],
    ['1200000000000000001', '1200000000000000002'],
    ['12 sold, 12 reserved', '预订12张'], ['50 tickets', '15张票'], ['10-20', '20至10'],
    ['1,000 users and 1234 km', '1 000人和1.234公里'], ['Install 1.10', '安装 1.1'],
  ])('blocks a different or dropped value %s / %s', (source, target) => {
    expect(changedQuantities(source, target, true)).toBe(true);
  });

  it('normalizes only the syntax of known markers, preserving identity, kind and order', () => {
    const msg = 'Use <x1/> in <g2>step 3</g2>.';
    for (const part of ['<x1/>', '<x1 />', '<x1></x1>', '<x1> </x1>']) {
      expect(sameMarkers(msg, '请在' + part + '的<g2>第三步</g2>使用')).toBe(true);
    }
    for (const value of ['<x2/><g2>三</g2>', '<x1/><x1/><g2>三</g2>', '<g2>三</g2><x1/>',
      '<g1></g1><g2>三</g2>', '<x1/><g2>三', '<x1/><g2>三</g3>']) {
      expect(sameMarkers(msg, value)).toBe(false);
    }
    expect(changedQuantities('3 days', '三天', false)).toBe(true);
  });
});
