-- Tag publisher-owned boards that predate benchmark sources, so model pages and the benchmarks index group them
-- with the rest of the publisher's results: Artificial Analysis' indexes sit with its evaluations, Epoch's ECI with
-- its benchmarking hub, Arena's overall boards with their category slices, and the Vals Index with Vals AI's other boards.
-- Data only; each update is skipped when the source isn't registered (a fresh database).

update public.v2_benchmarks
set source_id = 'artificial-analysis', updated_at = now()
where source_id is null
  and (benchmark_id ~ '^aa-(intelligence|coding|agentic)-index(-cost)?-v[0-9]+$'
    or benchmark_id in ('aa-progress-index-v1', 'aa-briefcase'))
  and exists (select 1 from public.v2_benchmark_sources where source_id = 'artificial-analysis');

update public.v2_benchmarks
set source_id = 'epoch-tasks', updated_at = now()
where source_id is null
  and benchmark_id = 'epoch-capabilities-index'
  and exists (select 1 from public.v2_benchmark_sources where source_id = 'epoch-tasks');

update public.v2_benchmarks
set source_id = 'lmarena', updated_at = now()
where source_id is null
  and benchmark_id in ('lmarena-text', 'lmarena-webdev')
  and exists (select 1 from public.v2_benchmark_sources where source_id = 'lmarena');

update public.v2_benchmarks
set source_id = 'vals-index', updated_at = now()
where source_id is null
  and benchmark_id = 'vals-index'
  and exists (select 1 from public.v2_benchmark_sources where source_id = 'vals-index');
