import { getCompanyBankAccounts, type CompanyBankAccount } from '../utils/receiptSettings';
import { fetchCashMovements, getLocalStorageMovements, saveLocalStorageMovements, createCashMovement, deleteCashMovement, updateCashMovement, addDeletedMovementId, getDeletedMovementIds, type CashMovement } from './cashMovementsService';
import { fetchInvoices, getLocalStorageInvoices, deleteInvoice, updateInvoice, type Invoice } from './invoicesService';
import { getStoredReceipts, getDeletedReceiptIds, deleteFinancingReceipt } from './financingReceiptsService';
import { getLocalInvoicePayments, saveLocalInvoicePayments, deleteSingleInvoicePayment, updateSingleInvoicePayment } from './invoicePaymentsService';
import { supabase, isSupabaseConfigured } from '../lib/supabase';

export interface BankTransaction {
  id: string;
  bank_account_id: string;
  bank_account_name: string;
  type: 'Ingreso' | 'Egreso';
  amount: number;
  concept: string;
  reference?: string;
  payment_method?: 'Efectivo' | 'Transferencia' | 'Tarjeta' | 'Cheque' | string;
  category?: 'Venta / Facturación' | 'Depósito / Transferencia' | 'Retiro / Pago' | 'Cobro Financiamiento' | 'Aporte de Capital' | 'Gasto / Servicio' | 'Movimiento de Efectivo' | 'Cobro con Tarjeta' | 'Pago con Tarjeta' | 'Otro';
  date: string;
  created_by?: string;
  source_id?: string;
  source_type?: 'invoice' | 'cash_movement' | 'financing_payment' | 'manual_bank' | 'invoice_payment';
}

export interface BankAccountWithBalance extends CompanyBankAccount {
  currentBalance: number;
  totalDeposits: number;
  totalWithdrawals: number;
  transactionCount: number;
}

export const CASH_ACCOUNT: CompanyBankAccount = {
  id: 'caja-general',
  bankName: 'Caja General (Efectivo)',
  accountNumber: 'CAJA-FISICA-01',
  accountType: 'Efectivo en Caja',
  currency: 'DOP',
  holderName: 'BRIANNA HEAVY EQUIPMENT S.R.L.',
  rnc: '132-91036-2'
};

const MANUAL_BANK_STORAGE_KEY = 'brianna_manual_bank_transactions';
const DELETED_BANK_TRANSACTIONS_KEY = 'brianna_deleted_bank_transactions';

export const getDeletedBankTransactionIds = (): Set<string> => {
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(DELETED_BANK_TRANSACTIONS_KEY) : null;
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr.map(String));
    }
  } catch {}
  return new Set();
};

export const addDeletedBankTransactionId = (id: string): void => {
  if (!id) return;
  try {
    const set = getDeletedBankTransactionIds();
    const str = String(id).trim();
    set.add(str);
    const clean = str.replace(/^(mov-|inv-|abono-|rcpt-|btx-)/, '');
    set.add(clean);
    set.add(`mov-${clean}`);
    set.add(`btx-${clean}`);
    set.add(`inv-${clean}`);
    set.add(`abono-${clean}`);
    set.add(`rcpt-${clean}`);
    if (typeof window !== 'undefined') {
      localStorage.setItem(DELETED_BANK_TRANSACTIONS_KEY, JSON.stringify(Array.from(set)));
    }
  } catch {}
};

/**
 * Obtiene las transacciones bancarias directas guardadas localmente
 */
export const getManualBankTransactions = (): BankTransaction[] => {
  try {
    const raw = localStorage.getItem(MANUAL_BANK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    console.error('Error loading manual bank transactions:', err);
  }
  return [];
};

/**
 * Guarda transacciones manuales
 */
export const saveManualBankTransactions = (txs: BankTransaction[]): void => {
  try {
    localStorage.setItem(MANUAL_BANK_STORAGE_KEY, JSON.stringify(txs));
  } catch (err) {
    console.error('Error saving manual bank transactions:', err);
  }
};

/**
 * Agrega y consolida todas las transacciones bancarias de la empresa:
 * 1. Movimientos de efectivo/caja registrados con método "Transferencia" o cuenta bancaria.
 * 2. Facturas de venta pagadas por Transferencia (en POS, Facturas, etc.).
 * 3. Transacciones bancarias manuales directas.
 */
export const fetchAllBankTransactions = async (): Promise<BankTransaction[]> => {
  const bankAccounts = getCompanyBankAccounts();
  const defaultBank = bankAccounts.find(b => b.bankName.toLowerCase().includes('reserva')) || 
                      bankAccounts[0] || 
                      { id: 'banreservas', bankName: 'Banreservas' };

  // 1. Obtener datos locales inmediatos (0 ms)
  const localMovements = getLocalStorageMovements();
  const localInvoices = getLocalStorageInvoices();

  // 2. Intentar refrescar desde la red/servidor
  const [remoteMovements, remoteInvoices] = await Promise.all([
    fetchCashMovements().catch(() => [] as CashMovement[]),
    fetchInvoices().catch(() => [] as Invoice[])
  ]);

  // 3. Usar movimientos actualizados (fetchCashMovements ya fusiona Supabase + locales no sincronizados sin resucitar eliminados)
  const movementsMap = new Map<string, CashMovement>();
  const effectiveMovements = (remoteMovements && remoteMovements.length > 0) ? remoteMovements : (localMovements || []);
  effectiveMovements.forEach(m => {
    if (m?.id) {
      const localEx = (localMovements || []).find(lm => lm?.id === m.id);
      movementsMap.set(m.id, {
        ...m,
        bank_account_id: m.bank_account_id || localEx?.bank_account_id,
        bank_account_name: m.bank_account_name || localEx?.bank_account_name
      });
    }
  });
  const allMovements = Array.from(movementsMap.values());

  // 4. Fusionar facturas locales y remotas
  const invoicesMap = new Map<string, Invoice>();
  (localInvoices || []).forEach(inv => { if (inv?.id) invoicesMap.set(inv.id, inv); });
  (remoteInvoices || []).forEach(inv => {
    if (inv?.id) {
      const ex = invoicesMap.get(inv.id);
      invoicesMap.set(inv.id, { 
        ...ex, 
        ...inv, 
        bank_account_id: ex?.bank_account_id || (inv as any).bank_account_id,
        bank_account_name: ex?.bank_account_name || (inv as any).bank_account_name,
        transfer_reference: ex?.transfer_reference || (inv as any).transfer_reference,
      });
    }
  });
  const allInvoices = Array.from(invoicesMap.values());

  const manualTxs = getManualBankTransactions();
  const aggregated: BankTransaction[] = [];
  const seenIds = new Set<string>();

  const deletedBankIds = getDeletedBankTransactionIds();
  const deletedMovementIds = getDeletedMovementIds();
  const deletedReceiptIds = getDeletedReceiptIds();

  const isBankTxDeleted = (id?: string, sourceId?: string): boolean => {
    if (!id && !sourceId) return false;
    const check = (val?: string): boolean => {
      if (!val) return false;
      const s = String(val).trim();
      const clean = s.replace(/^(mov-|inv-|abono-|rcpt-|btx-)/, '');
      return deletedBankIds.has(s) || 
             deletedBankIds.has(clean) || 
             deletedBankIds.has(`mov-${clean}`) ||
             deletedMovementIds.has(s) || 
             deletedMovementIds.has(clean) ||
             deletedMovementIds.has(`mov-${clean}`) ||
             deletedReceiptIds.has(s) || 
             deletedReceiptIds.has(clean);
    };
    return check(id) || check(sourceId);
  };

  // A. Añadir transacciones bancarias manuales
  manualTxs.forEach(tx => {
    if (isBankTxDeleted(tx.id, tx.source_id)) return;
    if (!seenIds.has(tx.id)) {
      seenIds.add(tx.id);
      aggregated.push({
        ...tx,
        payment_method: tx.payment_method || (tx.bank_account_id === 'caja-general' ? 'Efectivo' : 'Transferencia')
      });
    }
  });

  // B. Añadir movimientos de caja (tanto transferencias bancarias como efectivo en caja)
  allMovements.forEach(m => {
    const txId = `mov-${m.id}`;
    if (isBankTxDeleted(txId, m.id)) return;
    if (seenIds.has(txId)) return;

    // Si este movimiento de caja es un espejo de un movimiento bancario manual (creado por createDirectBankTransaction),
    // omitirlo SOLO si ya existe un equivalente en manualTxs (localStorage de esta PC).
    // Si fue creado en otra PC y viene de Supabase, SÍ debe incluirse para mantener sincronización multi-equipo.
    const isMirrorBankRow = (m.concept || '').startsWith('[Banco: ');
    if (isMirrorBankRow) {
      const mDate = (m.created_at || '').slice(0, 10);
      const mAmt = Number(m.amount) || 0;
      const mRef = (m.reference || '').trim().toLowerCase();
      const existsInManual = manualTxs.some(mt => {
        if (mt.id === m.id || mt.source_id === m.id) return true;
        const mtDate = (mt.date || '').slice(0, 10);
        const mtAmt = Number(mt.amount) || 0;
        const mtRef = (mt.reference || '').trim().toLowerCase();
        const sameAmtAndType = mt.type === m.type && Math.abs(mtAmt - mAmt) < 0.01;
        if (!sameAmtAndType) return false;
        if (mRef && mtRef && mRef === mtRef) return true;
        return mtDate === mDate && (
          !m.bank_account_name ||
          !mt.bank_account_name ||
          mt.bank_account_name.toLowerCase().includes(m.bank_account_name.toLowerCase()) ||
          m.bank_account_name.toLowerCase().includes(mt.bank_account_name.toLowerCase())
        );
      });
      if (existsInManual) {
        return;
      }
    }

    // Si el movimiento de caja hace referencia explícita a una factura específica, verificar si esa factura sigue existiendo
    const conceptLower = (m.concept || '').toLowerCase();
    const isInvoiceMove = conceptLower.includes('factura #') || conceptLower.includes('factura ');
    if (isInvoiceMove && allInvoices.length > 0) {
      const matchFactura = conceptLower.match(/factura\s*#?([0-9a-z-]+)/i);
      const extractedNum = matchFactura ? matchFactura[1].trim() : '';
      const cleanExtracted = extractedNum.replace(/^0+/, '');
      if (extractedNum) {
        const invExists = allInvoices.some(inv => {
          const invNum = String(inv.invoice_number || '').trim().toLowerCase();
          const invClean = invNum.replace(/^0+/, '');
          return invNum === extractedNum.toLowerCase() || (cleanExtracted && invClean === cleanExtracted);
        });
        if (!invExists) {
          // La factura fue eliminada; no incluir este movimiento en bancos
          return;
        }
      }
    }

    seenIds.add(txId);

    const pm = (m.payment_method || '').toLowerCase();
    const isBankMove = pm.includes('transferencia') || 
                       pm.includes('transf') || 
                       pm.includes('tarjeta') ||
                       Boolean(m.bank_account_id) || 
                       Boolean(m.bank_account_name);

    if (isBankMove) {
      let bankId = m.bank_account_id || '';
      let bankName = m.bank_account_name || '';

      if (bankId && !bankName) {
        const found = bankAccounts.find(b => b.id === bankId);
        if (found) bankName = found.bankName;
      }
      if (bankName && !bankId) {
        const found = bankAccounts.find(b => 
          b.bankName.toLowerCase().includes(bankName.toLowerCase()) || 
          bankName.toLowerCase().includes(b.bankName.toLowerCase())
        );
        if (found) bankId = found.id;
      }
      if (!bankId || !bankName) {
        bankName = defaultBank.bankName;
        bankId = defaultBank.id;
      }

      const isCard = pm.includes('tarjeta');
      const cleanedBankConcept = (m.concept || '')
        .replace(/^\[Banco:\s*[^\]]+\]\s*/i, '')
        .replace(/\[Banco Empresarial\]/gi, '')
        .replace(/\s*\)\s*$/, '')
        .trim();

      aggregated.push({
        id: txId,
        bank_account_id: bankId,
        bank_account_name: bankName,
        type: m.type === 'Ingreso' ? 'Ingreso' : 'Egreso',
        amount: Number(m.amount) || 0,
        concept: cleanedBankConcept || (m.type === 'Ingreso' ? (isCard ? 'Cobro con Tarjeta' : 'Depósito Bancario') : (isCard ? 'Pago con Tarjeta' : 'Retiro Bancario')),
        reference: m.reference || undefined,
        payment_method: isCard ? 'Tarjeta' : 'Transferencia',
        category: isCard 
          ? (m.type === 'Ingreso' ? 'Cobro con Tarjeta' : 'Pago con Tarjeta') 
          : (m.type === 'Ingreso' ? 'Depósito / Transferencia' : 'Retiro / Pago'),
        date: m.created_at || new Date().toISOString(),
        created_by: m.created_by || 'Sistema',
        source_id: m.id,
        source_type: 'cash_movement'
      });
    } else {
      // Movimiento en Efectivo (Caja)
      aggregated.push({
        id: txId,
        bank_account_id: 'caja-general',
        bank_account_name: 'Caja General (Efectivo)',
        type: m.type === 'Ingreso' ? 'Ingreso' : 'Egreso',
        amount: Number(m.amount) || 0,
        concept: m.concept || (m as any).reason || (m.type === 'Ingreso' ? 'Ingreso a Caja en Efectivo' : 'Egreso de Caja en Efectivo'),
        reference: m.reference || undefined,
        payment_method: 'Efectivo',
        category: 'Movimiento de Efectivo',
        date: m.created_at || new Date().toISOString(),
        created_by: m.created_by || (m as any).user_name || 'Harold Rosado',
        source_id: m.id,
        source_type: 'cash_movement'
      });
    }
  });

  // C. Añadir facturas de venta (Transferencias y Efectivo)
  allInvoices.forEach(inv => {
    const txId = `inv-${inv.id}`;
    if (isBankTxDeleted(txId, inv.id)) return;
    if (seenIds.has(txId)) return;
    seenIds.add(txId);

    const pm = (inv.payment_method || '').toLowerCase();
    const isTransfer = pm.includes('transferencia') || 
                       pm.includes('transf') || 
                       Boolean(inv.bank_account_id) || 
                       Boolean(inv.bank_account_name) ||
                       Boolean(inv.transfer_reference) ||
                       Boolean((inv as any).transferReference);

    const invNum = inv.ncf || inv.invoice_number || 'S/N';
    const client = inv.customer_name || 'Venta de Contado';

    if (isTransfer) {
      let assignedBankId = inv.bank_account_id || '';
      let assignedBankName = inv.bank_account_name || '';

      if (assignedBankId && !assignedBankName) {
        const matchBank = bankAccounts.find(b => b.id === assignedBankId);
        if (matchBank) assignedBankName = matchBank.bankName;
      }

      if (assignedBankName && !assignedBankId) {
        const matchBank = bankAccounts.find(b => 
          b.bankName.toLowerCase().includes(assignedBankName.toLowerCase()) || 
          assignedBankName.toLowerCase().includes(b.bankName.toLowerCase())
        );
        if (matchBank) assignedBankId = matchBank.id;
      }

      if (!assignedBankId || !assignedBankName) {
        assignedBankId = defaultBank.id;
        assignedBankName = defaultBank.bankName;
      }

      aggregated.push({
        id: txId,
        bank_account_id: assignedBankId,
        bank_account_name: assignedBankName,
        type: 'Ingreso',
        amount: Number(inv.total_amount) || 0,
        concept: `Cobro Venta Factura ${invNum} - ${client}`,
        reference: inv.transfer_reference || (inv as any).transferReference || undefined,
        payment_method: 'Transferencia',
        category: 'Venta / Facturación',
        date: inv.created_at || new Date().toISOString(),
        created_by: inv.cashier_name || 'Cajero POS',
        source_id: inv.id,
        source_type: 'invoice'
      });
    }
  });

  // C2. Añadir abonos a facturas a crédito (cobros)
  try {
    const paymentsMap = getLocalInvoicePayments();
    let orphanFound = false;
    const cleanedMap = { ...paymentsMap };

    Object.entries(paymentsMap).forEach(([key, summary]) => {
      const summaryInvNum = (summary.invoice_number || '').trim();
      const cleanSummaryNum = summaryInvNum.replace(/^0+/, '');
      const paddedSummaryNum = cleanSummaryNum ? cleanSummaryNum.padStart(6, '0') : '';

      // Verificar si la factura padre existe en allInvoices
      const invoiceExists = allInvoices.some(inv => {
        const invIdStr = String(inv.id || '');
        const invNumStr = String(inv.invoice_number || '').trim();
        const invCleanNum = invNumStr.replace(/^0+/, '');
        const invNcf = String(inv.ncf || '').trim();

        const matchId = Boolean(summary.invoice_id && (invIdStr === String(summary.invoice_id) || key === invIdStr));
        const matchNum = Boolean(
          (summaryInvNum && (invNumStr === summaryInvNum || invNumStr === key)) ||
          (cleanSummaryNum && (invCleanNum === cleanSummaryNum || key === cleanSummaryNum)) ||
          (paddedSummaryNum && (invNumStr === paddedSummaryNum || key === paddedSummaryNum))
        );
        const matchNcf = Boolean(summary.ncf && invNcf && (invNcf === summary.ncf || key === invNcf));

        return matchId || matchNum || matchNcf;
      });

      // Si la factura fue eliminada, descartar este abono de banco y purgarlo de la memoria
      if (!invoiceExists) {
        delete cleanedMap[key];
        orphanFound = true;
        return;
      }

      if (Array.isArray(summary.payments_history)) {
        summary.payments_history.forEach(p => {
          const txId = `abono-${p.id}`;
          if (isBankTxDeleted(txId, p.id)) return;
          if (seenIds.has(txId)) return;
          seenIds.add(txId);

          const pm = (p.method || 'Efectivo').toLowerCase();
          const isTransfer = pm.includes('transferencia') || pm.includes('transf') || pm.includes('usd') || pm.includes('banco');
          const isCard = pm.includes('tarjeta');

          // Resolver cuenta bancaria o caja guardada en el abono
          let assignedBankId = (p as any).bank_account_id || '';
          let assignedBankName = (p as any).bank_account_name || '';

          if (assignedBankId === 'caja-general' || (!assignedBankId && !isTransfer && !isCard)) {
            assignedBankId = 'caja-general';
            assignedBankName = 'Caja General (Efectivo)';
          } else if (assignedBankId) {
            const matchBank = bankAccounts.find(b => b.id === assignedBankId);
            if (matchBank) {
              assignedBankName = `${matchBank.bankName} - ${matchBank.accountNumber} (${matchBank.accountType || matchBank.currency})`;
            }
          }

          if (!assignedBankId && assignedBankName) {
            if (assignedBankName.toLowerCase().includes('caja')) {
              assignedBankId = 'caja-general';
              assignedBankName = 'Caja General (Efectivo)';
            } else {
              const matchBank = bankAccounts.find(b => 
                (b.accountNumber && assignedBankName.includes(b.accountNumber)) ||
                b.bankName.toLowerCase().includes(assignedBankName.toLowerCase()) ||
                assignedBankName.toLowerCase().includes(b.bankName.toLowerCase())
              );
              if (matchBank) {
                assignedBankId = matchBank.id;
                assignedBankName = `${matchBank.bankName} - ${matchBank.accountNumber} (${matchBank.accountType || matchBank.currency})`;
              }
            }
          }

          if (!assignedBankId || !assignedBankName) {
            if (isTransfer || isCard) {
              assignedBankId = defaultBank.id;
              assignedBankName = `${defaultBank.bankName} - ${defaultBank.accountNumber} (${defaultBank.accountType || defaultBank.currency})`;
            } else {
              assignedBankId = 'caja-general';
              assignedBankName = 'Caja General (Efectivo)';
            }
          }

          aggregated.push({
            id: txId,
            bank_account_id: assignedBankId,
            bank_account_name: assignedBankName,
            type: 'Ingreso',
            amount: Number(p.amount) || 0,
            concept: `Abono Factura #${summary.invoice_number || 'S/N'}${summary.customer_name ? ` - ${summary.customer_name}` : ''}`,
            reference: p.reference,
            payment_method: assignedBankId === 'caja-general' ? 'Efectivo' : (isCard ? 'Tarjeta' : 'Transferencia'),
            category: 'Venta / Facturación',
            date: p.date || new Date().toISOString(),
            created_by: p.cashier || 'Cajero',
            source_id: p.id,
            source_type: 'invoice_payment'
          });
        });
      }
    });

    if (orphanFound) {
      saveLocalInvoicePayments(cleanedMap);
      if (isSupabaseConfigured()) {
        try {
          await supabase.from('system_settings').upsert({
            key: 'invoice_payments',
            value: cleanedMap,
            updated_at: new Date().toISOString()
          }, { onConflict: 'key' });
        } catch {}
      }
    }
  } catch (err) {
    console.warn('Error adding invoice abonos to bank transactions:', err);
  }

  // D. Añadir recibos de financiamiento pagados por Transferencia
  try {
    const receipts = getStoredReceipts();
    receipts.forEach(r => {
      const txId = `rcpt-${r.id || r.receiptNumber}`;
      if (isBankTxDeleted(txId, r.id) || isBankTxDeleted(txId, r.receiptNumber)) return;
      if (seenIds.has(txId)) return;
      seenIds.add(txId);

      const rPm = (r.paymentMethod || 'Efectivo').toLowerCase();
      const isTransfer = rPm.includes('transferencia') || rPm.includes('transf') || Boolean(r.bankName);

      if (isTransfer) {
        let assignedBankId = defaultBank.id;
        let assignedBankName = defaultBank.bankName;

        if (r.bankName) {
          const matchBank = bankAccounts.find(b => 
            b.bankName.toLowerCase().includes(r.bankName!.toLowerCase()) || 
            r.bankName!.toLowerCase().includes(b.bankName.toLowerCase())
          );
          if (matchBank) {
            assignedBankId = matchBank.id;
            assignedBankName = matchBank.bankName;
          }
        }

        aggregated.push({
          id: txId,
          bank_account_id: assignedBankId,
          bank_account_name: assignedBankName,
          type: 'Ingreso',
          amount: Number(r.totalPaid) || 0,
          concept: `Cobro Cuota Financiamiento ${r.receiptNumber} - ${r.customerName}`,
          reference: r.referenceNumber || r.receiptNumber,
          payment_method: 'Transferencia',
          category: 'Cobro Financiamiento',
          date: r.paymentExecutionDate || r.createdAt || r.date || new Date().toISOString(),
          created_by: r.cashierName || 'Cobrador',
          source_id: r.id,
          source_type: 'financing_payment'
        });
      }
    });
  } catch (err) {
    console.warn('Error reading financing receipts for bank transactions:', err);
  }

  // Ordenar de más reciente a más antiguo
  return aggregated.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
};

/**
 * Registra una nueva transacción bancaria directa
 */
export const createDirectBankTransaction = async (data: {
  bank_account_id: string;
  bank_account_name: string;
  type: 'Ingreso' | 'Egreso';
  amount: number;
  concept: string;
  reference?: string;
  category?: BankTransaction['category'];
  date?: string;
  created_by?: string;
}): Promise<BankTransaction> => {
  const id = `btx-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const date = data.date || new Date().toISOString();
  const category = data.category || (data.type === 'Ingreso' ? 'Depósito / Transferencia' : 'Retiro / Pago');
  const created_by = data.created_by || localStorage.getItem('brianna_user_name') || 'Administrador';

  const newTx: BankTransaction = {
    id,
    bank_account_id: data.bank_account_id,
    bank_account_name: data.bank_account_name,
    type: data.type,
    amount: data.amount,
    concept: data.concept,
    reference: data.reference,
    payment_method: data.bank_account_id === 'caja-general' ? 'Efectivo' : 'Transferencia',
    category,
    date,
    created_by,
    source_type: 'manual_bank'
  };

  // Guardar en lista de transacciones manuales
  const current = getManualBankTransactions();
  saveManualBankTransactions([newTx, ...current]);

  // También crear un movimiento de caja sincronizado para que afecte Finanzas
  try {
    await createCashMovement({
      type: data.type,
      amount: data.amount,
      concept: `[Banco: ${data.bank_account_name}] ${data.concept}`,
      payment_method: data.bank_account_id === 'caja-general' ? 'Efectivo' : 'Transferencia',
      bank_account_id: data.bank_account_id === 'caja-general' ? undefined : data.bank_account_id,
      bank_account_name: data.bank_account_name,
      reference: data.reference,
      register_name: 'Banco Empresarial',
      created_by,
      created_at: date
    });
  } catch (err) {
    console.warn('Error mirroring bank transaction to cash movements:', err);
  }

  window.dispatchEvent(new CustomEvent('brianna_bank_transactions_changed', { detail: newTx }));
  return newTx;
};

/**
 * Calcula balances y estadísticas de cada cuenta bancaria de la empresa y de la caja de efectivo
 */
export const calculateBankAccountsSummary = (
  accounts: CompanyBankAccount[],
  transactions: BankTransaction[]
): {
  accountsWithBalances: BankAccountWithBalance[];
  cashAccountWithBalance: BankAccountWithBalance;
  allAccountsWithBalances: BankAccountWithBalance[];
  totalGlobalBalance: number;
  totalBankBalance: number;
  totalCashBalance: number;
  totalGlobalDeposits: number;
  totalGlobalWithdrawals: number;
  totalTransactionsCount: number;
} => {
  let totalBankDeposits = 0;
  let totalBankWithdrawals = 0;

  const accountsWithBalances: BankAccountWithBalance[] = accounts.map(acc => {
    // Filtrar transacciones para esta cuenta bancaria
    const accountTxs = transactions.filter(t => {
      if (t.bank_account_id === 'caja-general') return false;
      if (t.bank_account_id === acc.id) return true;
      if (t.bank_account_name && acc.accountNumber && (t.bank_account_name.includes(acc.accountNumber) || t.concept?.includes(acc.accountNumber))) return true;
      const firstWithThisBankName = accounts.find(a => 
        a.bankName.toLowerCase().trim() === acc.bankName.toLowerCase().trim()
      );
      if (firstWithThisBankName?.id === acc.id) {
        return (
          t.bank_account_name.toLowerCase().includes(acc.bankName.toLowerCase()) ||
          acc.bankName.toLowerCase().includes(t.bank_account_name.toLowerCase())
        );
      }
      return false;
    });

    let totalDeposits = 0;
    let totalWithdrawals = 0;

    accountTxs.forEach(t => {
      const amt = Number(t.amount) || 0;
      if (t.type === 'Ingreso') {
        totalDeposits += amt;
      } else {
        totalWithdrawals += amt;
      }
    });

    totalBankDeposits += totalDeposits;
    totalBankWithdrawals += totalWithdrawals;

    return {
      ...acc,
      currentBalance: totalDeposits - totalWithdrawals,
      totalDeposits,
      totalWithdrawals,
      transactionCount: accountTxs.length
    };
  });

  // Calcular balance y transacciones de Caja General (Efectivo)
  const cashTxs = transactions.filter(t => 
    t.bank_account_id === 'caja-general' || 
    (t.payment_method || '').toLowerCase() === 'efectivo'
  );

  let cashDeposits = 0;
  let cashWithdrawals = 0;

  cashTxs.forEach(t => {
    const amt = Number(t.amount) || 0;
    if (t.type === 'Ingreso') {
      cashDeposits += amt;
    } else {
      cashWithdrawals += amt;
    }
  });

  const cashAccountWithBalance: BankAccountWithBalance = {
    ...CASH_ACCOUNT,
    currentBalance: cashDeposits - cashWithdrawals,
    totalDeposits: cashDeposits,
    totalWithdrawals: cashWithdrawals,
    transactionCount: cashTxs.length
  };

  const totalBankBalance = totalBankDeposits - totalBankWithdrawals;
  const totalCashBalance = cashDeposits - cashWithdrawals;
  const totalGlobalDeposits = totalBankDeposits + cashDeposits;
  const totalGlobalWithdrawals = totalBankWithdrawals + cashWithdrawals;

  return {
    accountsWithBalances,
    cashAccountWithBalance,
    allAccountsWithBalances: [...accountsWithBalances, cashAccountWithBalance],
    totalGlobalBalance: totalBankBalance + totalCashBalance,
    totalBankBalance,
    totalCashBalance,
    totalGlobalDeposits,
    totalGlobalWithdrawals,
    totalTransactionsCount: transactions.length
  };
};

/**
 * Elimina una transacción bancaria o movimiento de fondos
 */
export const deleteBankTransaction = async (tx: BankTransaction): Promise<boolean> => {
  if (!tx || !tx.id) return false;

  const rawId = String(tx.id).trim();
  const sourceId = String(tx.source_id || '').trim();
  const cleanId = rawId.replace(/^(mov-|inv-|abono-|rcpt-|btx-)/, '');

  // 1. Añadir a listas negras persistentes locales
  addDeletedBankTransactionId(rawId);
  if (sourceId) addDeletedBankTransactionId(sourceId);
  if (cleanId) addDeletedBankTransactionId(cleanId);
  addDeletedMovementId(rawId);
  if (sourceId) addDeletedMovementId(sourceId);
  if (cleanId) addDeletedMovementId(cleanId);

  // 2. Si es un abono a factura de venta
  if (rawId.startsWith('abono-') || tx.source_type === 'invoice_payment') {
    const paymentId = sourceId || cleanId;
    try {
      await deleteSingleInvoicePayment(paymentId);
    } catch (e) {
      console.warn('Error borrando abono de factura:', e);
    }
  }

  // 3. Si es una factura de venta (contado o crédito)
  if (tx.source_type === 'invoice' || rawId.startsWith('inv-')) {
    const invId = sourceId || cleanId;
    try {
      await deleteInvoice(invId);
    } catch (e) {
      console.warn('Error borrando factura:', e);
    }
  }

  // 4. Si es un movimiento de efectivo o transferencia de caja
  if (tx.source_type === 'cash_movement' || rawId.startsWith('mov-')) {
    const movId = sourceId || cleanId;
    try {
      await deleteCashMovement(movId);
    } catch (e) {
      console.warn('Error borrando movimiento de caja:', e);
    }
  }

  // 5. Si es un recibo de financiamiento
  if (tx.source_type === 'financing_payment' || rawId.startsWith('rcpt-')) {
    const rcptId = sourceId || cleanId;
    try {
      await deleteFinancingReceipt(rcptId);
    } catch (e) {
      console.warn('Error borrando recibo de financiamiento:', e);
    }
  }

  // 6. Si es una transacción bancaria manual directa
  try {
    const current = getManualBankTransactions();
    const updated = current.filter(t => 
      t.id !== rawId && 
      t.id !== sourceId && 
      t.id !== cleanId &&
      t.source_id !== rawId &&
      t.source_id !== sourceId
    );
    if (updated.length !== current.length) {
      saveManualBankTransactions(updated);
    }
  } catch (e) {
    console.warn('Error limpiando transacciones bancarias manuales:', e);
  }

  // 7. Limpiar movimientos en localStorage creados como reflejo
  try {
    const currentMovements = getLocalStorageMovements();
    const updatedMovements = currentMovements.filter(m => {
      const mId = String(m?.id || '');
      if (mId === rawId || mId === sourceId || mId === cleanId) return false;
      if (tx.reference && m.reference && m.reference === tx.reference) return false;
      return true;
    });
    if (updatedMovements.length !== currentMovements.length) {
      saveLocalStorageMovements(updatedMovements);
    }
  } catch {}

  // 8. Intentar eliminar de Supabase si corresponde
  if (isSupabaseConfigured()) {
    try {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const targetUuid = [sourceId, cleanId, rawId].find(id => isUuid.test(id));
      if (targetUuid) {
        await supabase.from('cash_movements').delete().eq('id', targetUuid);
      }
      if (tx.reference) {
        await supabase.from('cash_movements').delete().eq('reference', tx.reference);
      }
    } catch (err) {
      console.warn('Error al eliminar en Supabase:', err);
    }
  }

  // 9. Notificar a todas las pantallas
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('brianna_bank_transactions_changed', { detail: tx }));
    window.dispatchEvent(new CustomEvent('brianna_cash_movements_changed', { detail: tx }));
  }

  return true;
};

/**
 * Actualiza los datos de una transacción bancaria o movimiento de fondos
 */
export const updateBankTransaction = async (
  tx: BankTransaction,
  updates: {
    concept?: string;
    amount?: number;
    type?: 'Ingreso' | 'Egreso';
    reference?: string;
    bank_account_id?: string;
    bank_account_name?: string;
    payment_method?: string;
    date?: string;
    category?: any;
    created_by?: string;
  }
): Promise<boolean> => {
  if (!tx || !tx.id) return false;

  // 1. Si es un abono a factura de venta
  if (tx.id.startsWith('abono-') || tx.source_type === 'invoice_payment') {
    const paymentId = tx.source_id || tx.id.replace(/^abono-/, '');
    const success = await updateSingleInvoicePayment(paymentId, {
      amount: updates.amount,
      reference: updates.reference,
      bank_account_id: updates.bank_account_id,
      bank_account_name: updates.bank_account_name,
      payment_method: updates.payment_method,
      date: updates.date,
      created_by: updates.created_by,
      type: updates.type,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('brianna_bank_transactions_changed', { detail: tx }));
    }
    return success;
  }

  // 2. Si es una factura de venta (contado)
  if (tx.source_type === 'invoice' || tx.id.startsWith('inv-')) {
    const invId = tx.source_id || tx.id.replace(/^inv-/, '');
    await updateInvoice(invId, {
      total_amount: updates.amount !== undefined ? updates.amount : tx.amount,
      transfer_reference: updates.reference !== undefined ? updates.reference : tx.reference,
      bank_account_id: updates.bank_account_id !== undefined ? updates.bank_account_id : tx.bank_account_id,
      bank_account_name: updates.bank_account_name !== undefined ? updates.bank_account_name : tx.bank_account_name,
      payment_method: updates.payment_method !== undefined ? updates.payment_method : tx.payment_method,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('brianna_bank_transactions_changed', { detail: tx }));
    }
    return true;
  }

  // 3. Si es un movimiento de efectivo o transferencia de caja
  if (tx.source_type === 'cash_movement' || tx.id.startsWith('mov-')) {
    const movId = tx.source_id || tx.id.replace(/^mov-/, '');
    await updateCashMovement(movId, {
      concept: updates.concept !== undefined ? updates.concept : tx.concept,
      amount: updates.amount !== undefined ? updates.amount : tx.amount,
      type: updates.type !== undefined ? updates.type : tx.type,
      reference: updates.reference !== undefined ? updates.reference : tx.reference,
      bank_account_id: updates.bank_account_id !== undefined ? updates.bank_account_id : tx.bank_account_id,
      bank_account_name: updates.bank_account_name !== undefined ? updates.bank_account_name : tx.bank_account_name,
      payment_method: updates.payment_method !== undefined ? updates.payment_method : tx.payment_method,
      created_at: updates.date !== undefined ? updates.date : tx.date,
      created_by: updates.created_by !== undefined ? updates.created_by : tx.created_by,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('brianna_bank_transactions_changed', { detail: tx }));
    }
    return true;
  }

  // 4. Si es una transacción bancaria manual directa
  if (tx.source_type === 'manual_bank' || tx.id.startsWith('btx-')) {
    const current = getManualBankTransactions();
    const updated = current.map(t => {
      if (t.id === tx.id || t.id === tx.source_id) {
        return {
          ...t,
          ...updates,
          concept: updates.concept !== undefined ? updates.concept : t.concept,
          amount: updates.amount !== undefined ? updates.amount : t.amount,
          type: updates.type !== undefined ? updates.type : t.type,
          reference: updates.reference !== undefined ? updates.reference : t.reference,
          bank_account_id: updates.bank_account_id !== undefined ? updates.bank_account_id : t.bank_account_id,
          bank_account_name: updates.bank_account_name !== undefined ? updates.bank_account_name : t.bank_account_name,
          payment_method: updates.payment_method !== undefined ? updates.payment_method : t.payment_method,
          date: updates.date !== undefined ? updates.date : t.date,
          created_by: updates.created_by !== undefined ? updates.created_by : t.created_by,
        };
      }
      return t;
    });
    saveManualBankTransactions(updated);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('brianna_bank_transactions_changed', { detail: tx }));
    }
    return true;
  }

  return false;
};

