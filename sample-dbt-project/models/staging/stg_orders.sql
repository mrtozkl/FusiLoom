{{ config(materialized='view') }}

select
    id as order_id,
    user_id as customer_id,
    order_date,
    status,
    amount_cents / 100.0 as order_amount
from {{ source('raw_shop', 'orders') }}
