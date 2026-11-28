UPDATE public.level_config SET profit_split_pct = 95 WHERE profit_split_pct IS DISTINCT FROM 95;
SELECT level, profit_split_pct FROM level_config ORDER BY level;
