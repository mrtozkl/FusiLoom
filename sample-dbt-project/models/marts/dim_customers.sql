{{ config(materialized='table') }}

with customers as (
    select * from {{ ref('stg_customers') }}
),

customer_orders as (
    select * from {{ ref('int_customer_orders') }}
)

select
    c.customer_id,
    concat(c.first_name, ' ', c.last_name) as full_name,
    c.customer_email,
    co.first_order_date,
    co.most_recent_order_date,
    coalesce(co.number_of_orders, 0) as number_of_orders,
    coalesce(co.total_spent, 0) as lifetime_value
from customers c
left join customer_orders co
    on c.customer_id = co.customer_id
