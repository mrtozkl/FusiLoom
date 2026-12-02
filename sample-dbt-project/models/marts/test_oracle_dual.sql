{{ config(materialized='table') }}

select
    1 as test_id,
    'oracle_trino_ok' as status,
    current_timestamp as executed_at
