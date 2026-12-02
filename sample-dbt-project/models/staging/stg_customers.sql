{{ config(materialized='view') }}

with source as (
    select * from {{ source('raw_shop', 'customers') }}
),

renamed as (
    select
        id as customer_id,
        first_name,
        last_name,
        lower(email) as customer_email
    from source
)

select * from renamed
