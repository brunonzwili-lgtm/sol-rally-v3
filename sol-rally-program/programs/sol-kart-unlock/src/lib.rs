use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("3raqQWmXEpBKvjz21QTQQeTspxXHftnLuBg6jZ6GaoVP");

/// Sol Rally cosmetic kart unlocks.
///
/// This program grants permanent entitlements to use kart cosmetics. It
/// deliberately stores no speed, acceleration, handling, or payout data:
/// every kart has identical gameplay stats.
#[program]
pub mod sol_kart_unlock {
    use super::*;

    pub fn initialize_store(ctx: Context<InitializeStore>) -> Result<()> {
        let store = &mut ctx.accounts.store;
        store.authority = ctx.accounts.authority.key();
        store.treasury = ctx.accounts.treasury.key();
        store.treasury_bump = ctx.bumps.treasury;
        store.kart_count = 0;
        store.total_sales = 0;
        store.total_lamports = 0;
        Ok(())
    }

    pub fn register_kart(
        ctx: Context<RegisterKart>,
        id: u64,
        price_lamports: u64,
        name: String,
        metadata_uri: String,
        active: bool,
    ) -> Result<()> {
        require!(price_lamports > 0, KartError::InvalidPrice);
        require!(
            !name.is_empty() && name.len() <= MAX_NAME_LEN,
            KartError::InvalidName
        );
        require!(
            metadata_uri.len() <= MAX_METADATA_URI_LEN,
            KartError::InvalidMetadataUri
        );

        let kart = &mut ctx.accounts.kart;
        kart.store = ctx.accounts.store.key();
        kart.id = id;
        kart.price_lamports = price_lamports;
        kart.active = active;
        kart.name = name;
        kart.metadata_uri = metadata_uri;

        let store = &mut ctx.accounts.store;
        store.kart_count = store
            .kart_count
            .checked_add(1)
            .ok_or(KartError::MathOverflow)?;

        Ok(())
    }

    pub fn set_kart(
        ctx: Context<SetKart>,
        id: u64,
        price_lamports: u64,
        name: String,
        metadata_uri: String,
        active: bool,
    ) -> Result<()> {
        let _ = id;
        require!(price_lamports > 0, KartError::InvalidPrice);
        require!(
            !name.is_empty() && name.len() <= MAX_NAME_LEN,
            KartError::InvalidName
        );
        require!(
            metadata_uri.len() <= MAX_METADATA_URI_LEN,
            KartError::InvalidMetadataUri
        );

        let kart = &mut ctx.accounts.kart;
        kart.price_lamports = price_lamports;
        kart.name = name;
        kart.metadata_uri = metadata_uri;
        kart.active = active;

        Ok(())
    }

    pub fn purchase_kart(ctx: Context<PurchaseKart>, id: u64) -> Result<()> {
        require!(ctx.accounts.kart.id == id, KartError::KartIdMismatch);
        require!(ctx.accounts.kart.active, KartError::KartInactive);

        let price = ctx.accounts.kart.price_lamports;

        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.buyer.to_account_info(),
                    to: ctx.accounts.treasury.to_account_info(),
                },
            ),
            price,
        )?;

        let entitlement = &mut ctx.accounts.entitlement;
        entitlement.owner = ctx.accounts.buyer.key();
        entitlement.store = ctx.accounts.store.key();
        entitlement.kart = ctx.accounts.kart.key();
        entitlement.purchased_at = Clock::get()?.unix_timestamp;
        entitlement.paid_lamports = price;

        let store = &mut ctx.accounts.store;
        store.total_sales = store
            .total_sales
            .checked_add(1)
            .ok_or(KartError::MathOverflow)?;
        store.total_lamports = store
            .total_lamports
            .checked_add(price)
            .ok_or(KartError::MathOverflow)?;

        msg!(
            "Cosmetic kart {} unlocked by {} for {} lamports",
            id,
            ctx.accounts.buyer.key(),
            price
        );

        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, amount_lamports: u64) -> Result<()> {
        require!(amount_lamports > 0, KartError::InvalidAmount);

        let rent_minimum = Rent::get()?.minimum_balance(ctx.accounts.treasury.data_len());
        let available = ctx
            .accounts
            .treasury
            .lamports()
            .checked_sub(rent_minimum)
            .ok_or(KartError::InsufficientTreasury)?;
        require!(
            amount_lamports <= available,
            KartError::InsufficientTreasury
        );

        let store_key = ctx.accounts.store.key();
        let treasury_bump = ctx.accounts.store.treasury_bump;
        let signer_seeds: &[&[&[u8]]] = &[&[b"treasury", store_key.as_ref(), &[treasury_bump]]];

        system_program::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.treasury.to_account_info(),
                    to: ctx.accounts.authority.to_account_info(),
                },
                signer_seeds,
            ),
            amount_lamports,
        )?;

        Ok(())
    }
}

const MAX_NAME_LEN: usize = 64;
const MAX_METADATA_URI_LEN: usize = 200;

#[account]
#[derive(InitSpace)]
pub struct Store {
    pub authority: Pubkey,
    pub treasury: Pubkey,
    pub treasury_bump: u8,
    pub kart_count: u64,
    pub total_sales: u64,
    pub total_lamports: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Kart {
    pub store: Pubkey,
    pub id: u64,
    pub price_lamports: u64,
    pub active: bool,
    #[max_len(64)]
    pub name: String,
    #[max_len(200)]
    pub metadata_uri: String,
}

#[account]
#[derive(InitSpace)]
pub struct Entitlement {
    pub owner: Pubkey,
    pub store: Pubkey,
    pub kart: Pubkey,
    pub purchased_at: i64,
    pub paid_lamports: u64,
}

#[derive(Accounts)]
pub struct InitializeStore<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + Store::INIT_SPACE,
        seeds = [b"store", authority.key().as_ref()],
        bump
    )]
    pub store: Account<'info, Store>,

    /// CHECK: PDA owned by the System Program that only holds lamports.
    #[account(
        seeds = [b"treasury", store.key().as_ref()],
        bump
    )]
    pub treasury: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct RegisterKart<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = authority,
        seeds = [b"store", authority.key().as_ref()],
        bump
    )]
    pub store: Account<'info, Store>,

    #[account(
        init,
        payer = authority,
        space = 8 + Kart::INIT_SPACE,
        seeds = [b"kart", store.key().as_ref(), id.to_le_bytes().as_ref()],
        bump
    )]
    pub kart: Account<'info, Kart>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct SetKart<'info> {
    pub authority: Signer<'info>,

    #[account(
        has_one = authority,
        seeds = [b"store", authority.key().as_ref()],
        bump
    )]
    pub store: Account<'info, Store>,

    #[account(
        mut,
        has_one = store,
        seeds = [b"kart", store.key().as_ref(), id.to_le_bytes().as_ref()],
        bump,
        constraint = kart.id == id @ KartError::KartIdMismatch
    )]
    pub kart: Account<'info, Kart>,
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct PurchaseKart<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,

    #[account(mut)]
    pub store: Account<'info, Store>,

    #[account(
        seeds = [b"kart", store.key().as_ref(), id.to_le_bytes().as_ref()],
        bump,
        has_one = store @ KartError::KartStoreMismatch,
        constraint = kart.id == id @ KartError::KartIdMismatch,
        constraint = kart.active @ KartError::KartInactive
    )]
    pub kart: Account<'info, Kart>,

    #[account(
        init,
        payer = buyer,
        space = 8 + Entitlement::INIT_SPACE,
        seeds = [b"entitlement", kart.key().as_ref(), buyer.key().as_ref()],
        bump
    )]
    pub entitlement: Account<'info, Entitlement>,

    /// CHECK: PDA validated against the store's treasury bump.
    #[account(
        mut,
        seeds = [b"treasury", store.key().as_ref()],
        bump = store.treasury_bump
    )]
    pub treasury: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        has_one = authority,
        seeds = [b"store", authority.key().as_ref()],
        bump
    )]
    pub store: Account<'info, Store>,

    /// CHECK: PDA validated against the store's treasury bump.
    #[account(
        mut,
        seeds = [b"treasury", store.key().as_ref()],
        bump = store.treasury_bump
    )]
    pub treasury: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum KartError {
    #[msg("Price must be greater than zero")]
    InvalidPrice,
    #[msg("Name must be between 1 and 64 bytes")]
    InvalidName,
    #[msg("Metadata URI must be at most 200 bytes")]
    InvalidMetadataUri,
    #[msg("Kart is inactive")]
    KartInactive,
    #[msg("Kart does not belong to this store")]
    KartStoreMismatch,
    #[msg("Kart id mismatch")]
    KartIdMismatch,
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Withdrawal would take the treasury below the rent-exempt minimum")]
    InsufficientTreasury,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}
