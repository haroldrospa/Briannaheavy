import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ArrowUpTrayIcon,
  CheckCircleIcon,
  XCircleIcon,
  PrinterIcon,
  ArrowDownTrayIcon,
  PlusIcon,
  TrashIcon,
  CheckIcon,
  ArrowsRightLeftIcon,
  InformationCircleIcon,
  DocumentChartBarIcon,
  BookmarkSquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ArrowRightIcon,
  BuildingLibraryIcon,
  CalendarDaysIcon,
  MagnifyingGlassIcon
} from '@heroicons/react/24/outline';
import type { CompanyBankAccount } from '../../utils/receiptSettings';
import { 
  createDirectBankTransaction, 
  type BankTransaction 
} from '../../services/bankService';
import {
  type BankStatementLine,
  type BankReconciliationData,
  type BankReconciliationSettlement,
  loadReconciliationData,
  saveReconciliationData,
  clearReconciliationData,
  getReconciliationSettlements,
  saveReconciliationSettlement,
  deleteReconciliationSettlement,
  generateSettlementNumber,
  getPreviousPeriod,
  getNextPeriod,
  getPreviousClosingBalance,
  getAllPriorReconciledBookTxIds,
  parseBankStatementFile,
  runAutoReconciliation,
  calculateReconciliationSummary,
  exportReconciliationToExcel,
  isBankTaxOrFeeLine,
  sanitizeBankText,
  sanitizeAllStoredBankReconciliations
} from '../../services/bankReconciliationService';
import ReconciliationReportModal from './ReconciliationReportModal';
import ReconciliationHistoryView from './ReconciliationHistoryView';
import logo from '../../assets/logo.png';

interface BankReconciliationTabProps {
  bankAccounts: CompanyBankAccount[];
  transactions: BankTransaction[];
  onTransactionsUpdated: () => void;
}

const MONTHS = [
  { value: '01', label: 'Enero' },
  { value: '02', label: 'Febrero' },
  { value: '03', label: 'Marzo' },
  { value: '04', label: 'Abril' },
  { value: '05', label: 'Mayo' },
  { value: '06', label: 'Junio' },
  { value: '07', label: 'Julio' },
  { value: '08', label: 'Agosto' },
  { value: '09', label: 'Septiembre' },
  { value: '10', label: 'Octubre' },
  { value: '11', label: 'Noviembre' },
  { value: '12', label: 'Diciembre' },
];

// Helper para mostrar la fecha de manera exacta DD/MM/YYYY sin desfasajes de zona horaria
const formatDisplayDate = (dStr: string) => {
  if (!dStr) return '';
  const clean = sanitizeBankText(dStr);
  if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
    const parts = clean.slice(0, 10).split('-');
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return clean;
};

export default function BankReconciliationTab({
  bankAccounts,
  transactions,
  onTransactionsUpdated
}: BankReconciliationTabProps) {
  // Estado de selección
  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => {
    return bankAccounts[0]?.id || '';
  });

  const [period, setPeriod] = useState<string>(() => {
    const d = new Date();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    return `${d.getFullYear()}-${month}`;
  });

  // Desglose de Año y Mes del período activo para selección clara y directa
  const [currentYear, currentMonth] = useMemo(() => {
    if (!period || !period.includes('-')) {
      const d = new Date();
      return [d.getFullYear().toString(), String(d.getMonth() + 1).padStart(2, '0')];
    }
    const parts = period.split('-');
    return [parts[0], parts[1].padStart(2, '0')];
  }, [period]);

  const availableYears = useMemo(() => {
    const currentY = new Date().getFullYear();
    const years = [currentY - 3, currentY - 2, currentY - 1, currentY, currentY + 1, currentY + 2];
    const parsedY = parseInt(currentYear, 10);
    if (!isNaN(parsedY) && !years.includes(parsedY)) {
      years.push(parsedY);
      years.sort((a, b) => a - b);
    }
    return years;
  }, [currentYear]);

  const formattedPeriodName = useMemo(() => {
    const m = MONTHS.find(item => item.value === currentMonth);
    return `${m ? m.label : currentMonth} de ${currentYear}`;
  }, [currentMonth, currentYear]);

  const handleMonthChange = (newMonth: string) => {
    setPeriod(`${currentYear}-${newMonth}`);
  };

  const handleYearChange = (newYear: string) => {
    setPeriod(`${newYear}-${currentMonth}`);
  };

  const handleGoToCurrentMonth = () => {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    setPeriod(`${d.getFullYear()}-${m}`);
  };

  // Saldos según extracto
  const [openingBalance, setOpeningBalance] = useState<number>(0);
  const [closingBalance, setClosingBalance] = useState<number>(0);

  // Líneas del extracto y transacciones de libros conciliadas
  const [statementLines, setStatementLines] = useState<BankStatementLine[]>([]);
  const [reconciledBookTxIds, setReconciledBookTxIds] = useState<string[]>([]);
  // Opción para no cobrar ni incluir impuestos bancarios (0.15% Ley 288-04 ni comisiones)
  const [excludeBankTax, setExcludeBankTax] = useState<boolean>(true);

  // Estados de interfaz y retroalimentación
  const [subTab, setSubTab] = useState<'reconciler' | 'history'>('reconciler');
  const [isReportModalOpen, setIsReportModalOpen] = useState<boolean>(false);
  const [activeSettlementReport, setActiveSettlementReport] = useState<BankReconciliationSettlement | null>(null);
  const [livePrintNotes, setLivePrintNotes] = useState<string>('');

  // Lista de cuadres históricos guardados
  const [settlementsHistory, setSettlementsHistory] = useState<BankReconciliationSettlement[]>(() => {
    return getReconciliationSettlements();
  });

  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [feedbackMessage, setFeedbackMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [filterBooks, setFilterBooks] = useState<'all' | 'reconciled' | 'pending'>('all');
  const [filterStatement, setFilterStatement] = useState<'all' | 'reconciled' | 'pending'>('all');
  const [searchBooks, setSearchBooks] = useState<string>('');
  const [searchStatement, setSearchStatement] = useState<string>('');
  const [isManualLineModalOpen, setIsManualLineModalOpen] = useState<boolean>(false);

  // Escucha de eventos de actualización del historial de cuadres
  useEffect(() => {
    const handleSettlementsUpdate = () => {
      setSettlementsHistory(getReconciliationSettlements());
    };
    window.addEventListener('brianna_reconciliation_settlements_updated', handleSettlementsUpdate);
    return () => {
      window.removeEventListener('brianna_reconciliation_settlements_updated', handleSettlementsUpdate);
    };
  }, []);
  
  // Datos para agregar fila manual al extracto
  const [manualLineDate, setManualLineDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [manualLineConcept, setManualLineConcept] = useState<string>('');
  const [manualLineRef, setManualLineRef] = useState<string>('');
  const [manualLineType, setManualLineType] = useState<'Ingreso' | 'Egreso'>('Egreso');
  const [manualLineAmount, setManualLineAmount] = useState<string>('');

  // Abrir modal de renglón manual asegurando que la fecha por defecto corresponda al período actual
  const handleOpenManualLineModal = () => {
    const today = new Date().toISOString().split('T')[0];
    const currentPeriod = today.slice(0, 7);
    if (period === currentPeriod) {
      setManualLineDate(today);
    } else {
      setManualLineDate(`${period}-15`);
    }
    setIsManualLineModalOpen(true);
  };

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Cuenta bancaria seleccionada actualmente
  const selectedAccount = useMemo(() => {
    return bankAccounts.find(a => a.id === selectedAccountId) || bankAccounts[0];
  }, [bankAccounts, selectedAccountId]);

  // Asegurar cuenta válida inicial
  useEffect(() => {
    if (!selectedAccountId && bankAccounts.length > 0) {
      setSelectedAccountId(bankAccounts[0].id);
    }
  }, [bankAccounts, selectedAccountId]);

  // Opción para arrastrar partidas no conciliadas de meses anteriores (solo recomendado si el mes anterior fue cerrado)
  const [includePriorCarryover, setIncludePriorCarryover] = useState<boolean>(false);

  // Saldo de cierre del mes anterior (para continuidad de la secuencia mensual)
  const previousMonthClosingBalance = useMemo(() => {
    if (!selectedAccount?.id || !period) return null;
    return getPreviousClosingBalance(selectedAccount.id, period);
  }, [selectedAccount?.id, period, settlementsHistory]);

  // Activar arrastre automáticamente solo si existe un cuadre cerrado previo para esta cuenta
  useEffect(() => {
    if (!selectedAccount?.id || !period) return;
    const hasPriorSettlement = settlementsHistory.some(
      s => s.bankAccountId === selectedAccount.id && s.period < period
    );
    setIncludePriorCarryover(hasPriorSettlement);
  }, [selectedAccount?.id, period, settlementsHistory]);

  // Cantidad de partidas de meses anteriores no conciliadas (para mostrar al usuario si están ocultas)
  const priorCarryoverCount = useMemo(() => {
    if (!selectedAccount) return 0;
    const priorReconciledSet = getAllPriorReconciledBookTxIds(selectedAccount.id, period);
    return transactions.filter(tx => {
      const matchesId = tx.bank_account_id === selectedAccount.id;
      const matchesName = tx.bank_account_name.toLowerCase().includes(selectedAccount.bankName.toLowerCase());
      if (!matchesId && !matchesName) return false;
      if (!tx.date) return false;
      const txMonth = tx.date.slice(0, 7);
      return txMonth < period && !priorReconciledSet.has(tx.id);
    }).length;
  }, [transactions, selectedAccount?.id, period, settlementsHistory.length]);

  // Transacciones de libros filtradas para la cuenta y el período:
  // Incluye las transacciones del mes actual y, si el usuario lo habilita (o tiene cierre previo), partidas arrastradas de meses anteriores
  const periodBookTransactions = useMemo(() => {
    if (!selectedAccount) return [];

    const priorReconciledSet = getAllPriorReconciledBookTxIds(selectedAccount.id, period);

    return transactions.filter(tx => {
      // Filtrar por cuenta
      const matchesId = tx.bank_account_id === selectedAccount.id;
      const matchesName = tx.bank_account_name.toLowerCase().includes(selectedAccount.bankName.toLowerCase());
      if (!matchesId && !matchesName) return false;

      // Filtrar por período
      if (!tx.date) return false;
      const txMonth = tx.date.slice(0, 7); // "YYYY-MM"

      // No incluir transacciones de meses futuros
      if (txMonth > period) return false;

      // Partidas de meses anteriores
      if (txMonth < period) {
        if (!includePriorCarryover) return false;
        if (priorReconciledSet.has(tx.id)) return false;
      }

      return true;
    });
  }, [transactions, selectedAccount?.id, period, settlementsHistory.length, includePriorCarryover]);

  // Cargar estado de conciliación guardado al cambiar cuenta o período
  useEffect(() => {
    if (!selectedAccount?.id || !period) return;

    sanitizeAllStoredBankReconciliations();
    const saved = loadReconciliationData(selectedAccount.id, period);
    const prevClosing = getPreviousClosingBalance(selectedAccount.id, period);

    if (saved) {
      // Si el registro guardado tenía el valor dummy de prueba 500,000, limpiarlo
      const isDummy500k = saved.openingBalance === 500000;
      const effectiveOpenBal = (!isDummy500k && saved.openingBalance !== 0 && saved.openingBalance != null)
        ? saved.openingBalance
        : (prevClosing ?? 0);

      setOpeningBalance(effectiveOpenBal);
      let effectiveCloseBal = saved.closingBalance || 0;
      if (isDummy500k && effectiveCloseBal >= 500000) {
        effectiveCloseBal = Math.max(0, effectiveCloseBal - 500000 + effectiveOpenBal);
      }
      effectiveCloseBal = Math.round(effectiveCloseBal * 100) / 100;
      setClosingBalance(effectiveCloseBal);
      const cleanLines = (saved.statementLines || [])
        .filter(l => {
          if (l.id?.startsWith('stmt-gen-')) return false; // Purgar líneas simuladas
          if (excludeBankTax && isBankTaxOrFeeLine(l.concept, l.id)) return false;
          return true;
        })
        .map(l => ({
          ...l,
          concept: sanitizeBankText(l.concept),
          date: sanitizeBankText(l.date),
          reference: l.reference ? sanitizeBankText(l.reference) : undefined,
        }));
      setStatementLines(cleanLines);

      // Si las líneas guardadas eran simuladas y fueron purgadas, limpiar también los IDs conciliados artificialmente
      const hadSimulatedLines = (saved.statementLines || []).some(l => l.id?.startsWith('stmt-gen-'));
      if (cleanLines.length === 0 && hadSimulatedLines) {
        setReconciledBookTxIds([]);
        handleAutoSave([], [], effectiveOpenBal, effectiveCloseBal);
      } else {
        setReconciledBookTxIds(saved.reconciledBookTxIds || []);
      }
    } else {
      // Sin conciliación previa para este período: HEREDA automáticamente el Saldo Final del mes anterior!
      const inheritedOpen = prevClosing ?? 0;
      setOpeningBalance(inheritedOpen);
      setClosingBalance(0);
      setStatementLines([]);
      setReconciledBookTxIds([]);
    }
  }, [selectedAccount?.id, period, excludeBankTax, settlementsHistory.length]);

  // Resumen financiero de conciliación en tiempo real
  const summary = useMemo(() => {
    return calculateReconciliationSummary(
      periodBookTransactions,
      statementLines,
      reconciledBookTxIds,
      openingBalance,
      closingBalance
    );
  }, [periodBookTransactions, statementLines, reconciledBookTxIds, openingBalance, closingBalance]);

  // Balance de corte sugerido / calculado automáticamente según Saldo Inicial + Ingresos - Egresos
  const suggestedClosingBalance = useMemo(() => {
    // Si no hay saldo inicial y no hay extracto cargado, no inventar saldo de corte
    if (openingBalance === 0 && statementLines.length === 0) return 0;
    const netMovement = statementLines.length > 0
      ? summary.statementTotalCredits - summary.statementTotalDebits
      : summary.bookTotalIncome - summary.bookTotalExpense;
    return Math.round((openingBalance + netMovement) * 100) / 100;
  }, [openingBalance, statementLines.length, summary.statementTotalCredits, summary.statementTotalDebits, summary.bookTotalIncome, summary.bookTotalExpense]);

  // Guardar automáticamente los cambios en localStorage
  const handleAutoSave = (
    newStmtLines = statementLines,
    newReconciledIds = reconciledBookTxIds,
    newOpenBal = openingBalance,
    newCloseBal = closingBalance
  ) => {
    if (!selectedAccount?.id || !period) return;

    const record: BankReconciliationData = {
      id: `rec-${selectedAccount.id}-${period}`,
      bankAccountId: selectedAccount.id,
      bankAccountName: selectedAccount.bankName,
      period,
      openingBalance: newOpenBal,
      closingBalance: newCloseBal,
      statementLines: newStmtLines,
      reconciledBookTxIds: newReconciledIds,
      lastUpdated: new Date().toISOString()
    };
    saveReconciliationData(record);
  };

  const showFeedback = (type: 'success' | 'error' | 'info', text: string) => {
    setFeedbackMessage({ type, text });
    setTimeout(() => setFeedbackMessage(null), 4500);
  };

  // 1. Manejo de subida de archivo Excel/CSV
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    try {
      const parsedLines = await parseBankStatementFile(file);
      if (parsedLines.length === 0) {
        showFeedback('error', 'No se pudieron extraer transacciones válidas del archivo seleccionado.');
        return;
      }

      // Si excludeBankTax está activo, omitir cargos de impuesto bancario (0.15% Ley 288-04 y comisiones)
      const sanitizedLines = parsedLines.map(l => ({
        ...l,
        concept: sanitizeBankText(l.concept),
        date: sanitizeBankText(l.date),
        reference: l.reference ? sanitizeBankText(l.reference) : undefined,
      }));
      const finalLines = excludeBankTax
        ? sanitizedLines.filter(l => !isBankTaxOrFeeLine(l.concept, l.id))
        : sanitizedLines;
      const omittedCount = parsedLines.length - finalLines.length;

      setStatementLines(finalLines);
      handleAutoSave(finalLines, reconciledBookTxIds, openingBalance, closingBalance);
      showFeedback(
        'success', 
        `Se importaron ${finalLines.length} movimientos del extracto bancario${omittedCount > 0 ? ` (se omitieron ${omittedCount} cargos de impuestos del banco/0.15%)` : ''}.`
      );
    } catch (err) {
      console.error('Error al procesar archivo:', err);
      showFeedback('error', 'Error al leer el archivo. Asegúrate de que sea un Excel (.xlsx) o CSV válido.');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // 2. Ejecutar Auto-Conciliación Inteligente
  const handleRunAutoMatch = () => {
    if (statementLines.length === 0) {
      showFeedback('info', 'Debes cargar primero el extracto bancario en Excel/CSV o agregar movimientos.');
      return;
    }

    const result = runAutoReconciliation(
      periodBookTransactions,
      statementLines,
      reconciledBookTxIds
    );

    setReconciledBookTxIds(result.reconciledBookIds);
    setStatementLines(result.updatedStatementLines);
    handleAutoSave(result.updatedStatementLines, result.reconciledBookIds, openingBalance, closingBalance);

    if (result.matchCount > 0) {
      showFeedback('success', `¡Auto-Conciliación exitosa! Se emparejaron ${result.matchCount} movimientos automáticamente.`);
    } else {
      showFeedback('info', 'No se encontraron coincidencias automáticas adicionales por referencia o monto exacto.');
    }

    // Mostrar reporte con los resultados de la conciliación de inmediato
    setActiveSettlementReport(null);
    setIsReportModalOpen(true);
  };

  // 2b. Cargar / Pasar movimientos seleccionados de libros al extracto bancario de la conciliación
  const handleCopySelectedBooksToStatement = () => {
    // Si hay seleccionados específicos, usar esos; si no, usar los visibles
    const targetBookTxs = reconciledBookTxIds.length > 0
      ? periodBookTransactions.filter(tx => reconciledBookTxIds.includes(tx.id))
      : visibleBookTransactions;

    if (targetBookTxs.length === 0) {
      showFeedback('info', 'Selecciona primero los movimientos de libros que deseas subir a la conciliación.');
      return;
    }

    // Convertir las transacciones reales de libros a renglones del extracto
    const newStatementLines: BankStatementLine[] = targetBookTxs.map((tx) => ({
      id: `stmt-bk-${tx.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      date: tx.date ? tx.date.split('T')[0] : `${period}-01`,
      concept: tx.concept,
      reference: tx.reference || undefined,
      type: tx.type,
      amount: Number(tx.amount) || 0,
      status: 'reconciled',
      matchedTransactionId: tx.id
    }));

    // Asegurar que esos IDs queden como conciliados en libros
    const nextReconciledBookIds = Array.from(new Set([...reconciledBookTxIds, ...targetBookTxs.map(t => t.id)]));
    
    // Evitar duplicar si ya existían renglones con ese matchedTransactionId
    const existingFiltered = statementLines.filter(
      sl => !sl.matchedTransactionId || !targetBookTxs.some(t => t.id === sl.matchedTransactionId)
    );
    const combinedLines = [...newStatementLines, ...existingFiltered];

    // Calcular saldo de cierre congruente si no había saldo de cierre establecido
    const totalOut = combinedLines.filter(l => l.type === 'Egreso').reduce((s, l) => s + l.amount, 0);
    const totalIn = combinedLines.filter(l => l.type === 'Ingreso').reduce((s, l) => s + l.amount, 0);
    const calculatedClosing = Math.round((openingBalance + totalIn - totalOut) * 100) / 100;
    const nextClosing = closingBalance === 0 ? calculatedClosing : Math.round(closingBalance * 100) / 100;

    setReconciledBookTxIds(nextReconciledBookIds);
    setStatementLines(combinedLines);
    if (closingBalance === 0) {
      setClosingBalance(calculatedClosing);
    }

    handleAutoSave(combinedLines, nextReconciledBookIds, openingBalance, nextClosing);
    showFeedback('success', `¡Listo! Se subieron ${newStatementLines.length} movimientos al extracto de la conciliación y quedaron conciliados.`);
  };

  // 2c. Guardar el estado de conciliación como un Cuadre en el Historial
  const handleSaveToHistory = (notesText: string = '') => {
    if (!selectedAccount?.id || !period) return;

    const currentUserName = localStorage.getItem('brianna_user_name') || 'Harold Rosado';
    const settlementNumber = generateSettlementNumber(period, selectedAccount.bankName);

    const settlement: BankReconciliationSettlement = {
      id: `settle_${Date.now()}`,
      settlementNumber,
      bankAccountId: selectedAccount.id,
      bankAccountName: selectedAccount.bankName,
      bankAccountNumber: selectedAccount.accountNumber,
      currency: selectedAccount.currency,
      period,
      createdAt: new Date().toISOString(),
      createdBy: currentUserName,
      openingBalance,
      closingBalance,
      summary,
      matchedCount: reconciledBookTxIds.length,
      totalBookCount: periodBookTransactions.length,
      reconciledBookCount: reconciledBookTxIds.length,
      unreconciledBookCount: periodBookTransactions.length - reconciledBookTxIds.length,
      totalStmtCount: statementLines.length,
      reconciledStmtCount: statementLines.filter(l => l.status === 'reconciled').length,
      unreconciledStmtCount: statementLines.filter(l => l.status !== 'reconciled').length,
      isBalanced: summary.isBalanced,
      notes: notesText.trim() || undefined,
      bookTransactionsSnapshot: periodBookTransactions,
      statementLinesSnapshot: statementLines,
      reconciledBookTxIds
    };

    saveReconciliationSettlement(settlement);
    setSettlementsHistory(getReconciliationSettlements());
    showFeedback('success', `¡Cuadre ${settlementNumber} guardado en el historial de conciliaciones exitosamente!`);
  };

  // 2d. Guardar el mes actual y continuar automáticamente la secuencia hacia el siguiente mes
  const handleSaveAndAdvanceToNextMonth = (notesText: string = '') => {
    if (!selectedAccount?.id || !period) return;

    // 1. Guardar primero el cuadre del período actual
    handleSaveToHistory(notesText);

    // 2. Determinar el siguiente período
    const nextPeriod = getNextPeriod(period);
    const currentClosing = closingBalance;

    // 3. Cambiar el período al siguiente mes
    setPeriod(nextPeriod);

    // 4. Si el mes siguiente no tiene datos guardados, asignar el saldo final como saldo inicial
    const existingNext = loadReconciliationData(selectedAccount.id, nextPeriod);
    if (!existingNext) {
      setOpeningBalance(currentClosing);
      setClosingBalance(0);
      setStatementLines([]);
      setReconciledBookTxIds([]);
    }

    // Cerrar modal de reporte si estaba abierto
    setIsReportModalOpen(false);
    setActiveSettlementReport(null);

    showFeedback(
      'success',
      `✓ Cuadre de ${period} guardado en historial. Avanzaste a ${nextPeriod} con Saldo Inicial arrastrado de RD$ ${currentClosing.toLocaleString('es-DO', { minimumFractionDigits: 2 })}.`
    );
  };

  // 2e. Acciones para el Historial de Cuadres
  const handleViewHistoricalReport = (settlement: BankReconciliationSettlement) => {
    setActiveSettlementReport(settlement);
    setIsReportModalOpen(true);
  };

  const handleLoadInReconciler = (accId: string, p: string) => {
    setSelectedAccountId(accId);
    setPeriod(p);
    setSubTab('reconciler');
    showFeedback('info', `Cargado período ${p} en el conciliador activo.`);
  };

  const handleDeleteHistoricalSettlement = (id: string) => {
    deleteReconciliationSettlement(id);
    setSettlementsHistory(getReconciliationSettlements());
    showFeedback('info', 'Registro de cuadre eliminado del historial.');
  };

  const handlePrintHistoricalSettlement = (settlement: BankReconciliationSettlement) => {
    setActiveSettlementReport(settlement);
    setTimeout(() => {
      window.print();
    }, 150);
  };

  // 3. Alternar conciliación manual de una transacción en libros
  const handleToggleBookTx = (txId: string) => {
    let nextIds: string[];
    if (reconciledBookTxIds.includes(txId)) {
      nextIds = reconciledBookTxIds.filter(id => id !== txId);
      // Desvincular de cualquier línea del extracto
      setStatementLines(prev => prev.map(l => l.matchedTransactionId === txId ? { ...l, status: 'pending', matchedTransactionId: undefined } : l));
    } else {
      nextIds = [...reconciledBookTxIds, txId];
    }
    setReconciledBookTxIds(nextIds);
    handleAutoSave(statementLines, nextIds, openingBalance, closingBalance);
  };

  // 4. Alternar conciliación manual de una línea del extracto
  const handleToggleStatementLine = (lineId: string) => {
    const updated: BankStatementLine[] = statementLines.map(line => {
      if (line.id === lineId) {
        const nextStatus: 'reconciled' | 'pending' = line.status === 'reconciled' ? 'pending' : 'reconciled';
        if (nextStatus === 'pending' && line.matchedTransactionId) {
          // Desmarcar en libros también si estaba enlazado
          setReconciledBookTxIds(prev => prev.filter(id => id !== line.matchedTransactionId));
        }
        return {
          ...line,
          status: nextStatus,
          matchedTransactionId: nextStatus === 'pending' ? undefined : line.matchedTransactionId
        };
      }
      return line;
    });

    setStatementLines(updated);
    handleAutoSave(updated, reconciledBookTxIds, openingBalance, closingBalance);
  };

  // 5. Registrar un movimiento faltante del banco directamente en los libros del sistema
  const handleRegisterStatementLineInBooks = async (line: BankStatementLine) => {
    if (!selectedAccount) return;

    try {
      const category = line.type === 'Ingreso' 
        ? 'Depósito / Transferencia' 
        : (line.concept.toLowerCase().includes('comisi') || line.concept.toLowerCase().includes('impuesto') || line.concept.toLowerCase().includes('itbis') || line.concept.toLowerCase().includes('retenci'))
          ? 'Gasto / Servicio'
          : 'Retiro / Pago';

      // Asegurar fecha ISO con mediodía para evitar cualquier desplazamiento de fecha por zona horaria
      const lineDateWithTime = line.date.includes('T') 
        ? line.date 
        : `${line.date}T12:00:00.000Z`;

      const linePeriod = line.date.slice(0, 7) || period;

      const newTx = await createDirectBankTransaction({
        bank_account_id: selectedAccount.id,
        bank_account_name: selectedAccount.bankName,
        type: line.type,
        amount: line.amount,
        concept: line.concept,
        reference: line.reference || `EXTR-${linePeriod}`,
        category,
        date: lineDateWithTime
      });

      // Marcar ambos como conciliados
      const nextBookIds = [...reconciledBookTxIds, newTx.id];
      const updatedStmtLines = statementLines.map(l => l.id === line.id ? { ...l, status: 'reconciled' as const, matchedTransactionId: newTx.id } : l);

      setReconciledBookTxIds(nextBookIds);
      setStatementLines(updatedStmtLines);
      handleAutoSave(updatedStmtLines, nextBookIds, openingBalance, closingBalance);

      onTransactionsUpdated();
      showFeedback('success', `Movimiento "${line.concept}" registrado y conciliado en libros correctamente.`);
    } catch (err) {
      console.error('Error al registrar en libros:', err);
      showFeedback('error', 'Error al registrar el movimiento en el sistema.');
    }
  };

  // 6. Agregar línea manual al extracto
  const handleAddManualLine = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(manualLineAmount);
    if (isNaN(amt) || amt <= 0 || !manualLineConcept.trim()) {
      showFeedback('error', 'Por favor ingresa un concepto válido y monto mayor a 0.');
      return;
    }

    const newLine: BankStatementLine = {
      id: `stmt-manual-${Date.now()}`,
      date: manualLineDate,
      concept: manualLineConcept.trim(),
      reference: manualLineRef.trim() || undefined,
      type: manualLineType,
      amount: amt,
      status: 'pending'
    };

    const targetPeriod = manualLineDate.slice(0, 7); // "YYYY-MM"

    if (targetPeriod !== period && selectedAccount?.id) {
      // Si el usuario ingresó una fecha que corresponde a OTRO mes (ej. fecha del 2026-10 estando en 2026-11),
      // se debe ubicar y guardar en el período correspondiente (targetPeriod) y navegar a ese mes.
      const targetSaved = loadReconciliationData(selectedAccount.id, targetPeriod);
      const existingLines = targetSaved?.statementLines || [];
      const updatedTargetLines = [newLine, ...existingLines];

      const targetRecord: BankReconciliationData = {
        id: targetSaved?.id || `rec-${selectedAccount.id}-${targetPeriod}`,
        bankAccountId: selectedAccount.id,
        bankAccountName: selectedAccount.bankName,
        period: targetPeriod,
        openingBalance: targetSaved?.openingBalance || 0,
        closingBalance: targetSaved?.closingBalance || 0,
        statementLines: updatedTargetLines,
        reconciledBookTxIds: targetSaved?.reconciledBookTxIds || [],
        lastUpdated: new Date().toISOString()
      };
      saveReconciliationData(targetRecord);

      // Cambiar automáticamente el período activo para que el usuario vea su renglón en la fecha/mes correspondiente
      setPeriod(targetPeriod);
      showFeedback('success', `Renglón añadido al extracto y ubicado en el período ${targetPeriod}.`);
    } else {
      const nextLines = [newLine, ...statementLines];
      setStatementLines(nextLines);
      handleAutoSave(nextLines, reconciledBookTxIds, openingBalance, closingBalance);
      showFeedback('success', 'Renglón añadido al extracto bancario.');
    }

    setIsManualLineModalOpen(false);
    setManualLineConcept('');
    setManualLineRef('');
    setManualLineAmount('');
  };

  // 7. Eliminar renglón del extracto
  const handleDeleteStatementLine = (lineId: string) => {
    const nextLines = statementLines.filter(l => l.id !== lineId);
    setStatementLines(nextLines);
    handleAutoSave(nextLines, reconciledBookTxIds, openingBalance, closingBalance);
  };

  // 8. Reiniciar / Limpiar la conciliación
  const handleClearReconciliation = () => {
    if (!window.confirm('¿Estás seguro de que deseas reiniciar la conciliación de este período? Se desmarcarán los movimientos y se vaciará el extracto cargado.')) {
      return;
    }

    clearReconciliationData(selectedAccount.id, period);
    setOpeningBalance(0);
    setClosingBalance(0);
    setStatementLines([]);
    setReconciledBookTxIds([]);
    showFeedback('info', 'La conciliación de este período fue reiniciada.');
  };

  // 9. Exportar a Excel
  const handleExportExcel = () => {
    exportReconciliationToExcel(
      selectedAccount.bankName,
      period,
      summary,
      periodBookTransactions,
      statementLines,
      reconciledBookTxIds
    );
    showFeedback('success', 'Archivo de conciliación exportado en formato Excel.');
  };

  // 10. Imprimir Acta Oficial
  const handlePrint = (notesOverride?: string) => {
    if (typeof notesOverride === 'string') {
      setLivePrintNotes(notesOverride);
    }
    setTimeout(() => {
      window.print();
    }, 100);
  };

  const handlePrintLiveFromToolbar = () => {
    setActiveSettlementReport(null);
    setLivePrintNotes('');
    setTimeout(() => {
      window.print();
    }, 100);
  };

  // Datos consolidados y ordenados para el Acta Oficial impresa (con todos los detalles)
  const printData = useMemo(() => {
    const settlement = activeSettlementReport;
    const acc = settlement
      ? bankAccounts.find(a => a.id === settlement.bankAccountId)
      : selectedAccount;

    const currentSummary = settlement ? settlement.summary : summary;
    const rawBooks = settlement ? (settlement.bookTransactionsSnapshot || []) : periodBookTransactions;
    const rawStmt = settlement ? (settlement.statementLinesSnapshot || []) : statementLines;
    const recIds = settlement ? (settlement.reconciledBookTxIds || []) : reconciledBookTxIds;
    const recSet = new Set(recIds);

    const sortedStatementLines = [...rawStmt].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const sortedBookTxs = [...rawBooks].sort((a, b) => (a.date || '').localeCompare(b.date || ''));

    const pendingBookTxs = sortedBookTxs.filter(tx => !recSet.has(tx.id));
    const pendingStatementLines = sortedStatementLines.filter(l => l.status !== 'reconciled');

    const reconciledBookCount = sortedBookTxs.filter(tx => recSet.has(tx.id)).length;
    const reconciledStmtCount = sortedStatementLines.filter(l => l.status === 'reconciled').length;

    const currency = settlement ? (settlement.currency || 'DOP') : (acc?.currency || 'DOP');
    const currencyPrefix = currency === 'USD' ? 'US$' : 'RD$';
    const formatMoney = (val: number) =>
      `${currencyPrefix} ${Number(val || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const stmtTotalCredits = sortedStatementLines
      .filter(l => l.type === 'Ingreso')
      .reduce((accSum, l) => accSum + Number(l.amount || 0), 0);
    const stmtTotalDebits = sortedStatementLines
      .filter(l => l.type === 'Egreso')
      .reduce((accSum, l) => accSum + Number(l.amount || 0), 0);

    const bookTotalIncome = sortedBookTxs
      .filter(tx => tx.type === 'Ingreso')
      .reduce((accSum, tx) => accSum + Number(tx.amount || 0), 0);
    const bookTotalExpense = sortedBookTxs
      .filter(tx => tx.type === 'Egreso')
      .reduce((accSum, tx) => accSum + Number(tx.amount || 0), 0);

    return {
      isHistorical: !!settlement,
      settlementNumber: settlement?.settlementNumber,
      createdAt: settlement?.createdAt,
      createdBy: settlement?.createdBy || localStorage.getItem('brianna_user_name') || 'Harold Rosado',
      period: settlement ? settlement.period : period,
      bankAccountName: settlement ? settlement.bankAccountName : (acc?.bankName || 'N/A'),
      bankAccountNumber: settlement ? (settlement.bankAccountNumber || 'N/A') : (acc?.accountNumber || 'N/A'),
      currency,
      holderName: acc?.holderName || 'BRIANNA HEAVY EQUIPMENT',
      notes: settlement ? settlement.notes : (livePrintNotes.trim() || undefined),
      summary: currentSummary,
      statementLines: sortedStatementLines,
      bookTransactions: sortedBookTxs,
      reconciledBookSet: recSet,
      pendingBookTxs,
      pendingStatementLines,
      reconciledBookCount,
      reconciledStmtCount,
      stmtTotalCredits,
      stmtTotalDebits,
      bookTotalIncome,
      bookTotalExpense,
      formatMoney
    };
  }, [
    activeSettlementReport,
    bankAccounts,
    selectedAccount,
    summary,
    periodBookTransactions,
    statementLines,
    reconciledBookTxIds,
    period,
    livePrintNotes
  ]);

  // Filtrado de listas para la vista de usuario con buscador integrado
  const visibleBookTransactions = useMemo(() => {
    return periodBookTransactions.filter(tx => {
      const isRec = reconciledBookTxIds.includes(tx.id);
      if (filterBooks === 'reconciled' && !isRec) return false;
      if (filterBooks === 'pending' && isRec) return false;
      if (searchBooks.trim()) {
        const q = searchBooks.toLowerCase();
        const matchConcept = tx.concept?.toLowerCase().includes(q);
        const matchRef = tx.reference?.toLowerCase().includes(q);
        const matchAmt = tx.amount?.toString().includes(q);
        if (!matchConcept && !matchRef && !matchAmt) return false;
      }
      return true;
    });
  }, [periodBookTransactions, reconciledBookTxIds, filterBooks, searchBooks]);

  const visibleStatementLines = useMemo(() => {
    return statementLines.filter(line => {
      const isRec = line.status === 'reconciled';
      if (filterStatement === 'reconciled' && !isRec) return false;
      if (filterStatement === 'pending' && isRec) return false;
      if (searchStatement.trim()) {
        const q = searchStatement.toLowerCase();
        const matchConcept = line.concept?.toLowerCase().includes(q);
        const matchRef = line.reference?.toLowerCase().includes(q);
        const matchAmt = line.amount?.toString().includes(q);
        if (!matchConcept && !matchRef && !matchAmt) return false;
      }
      return true;
    });
  }, [statementLines, filterStatement, searchStatement]);

  // 6. Selección Masiva (Seleccionar Todo / Deseleccionar Todo) en Libros
  const selectedVisibleBooksCount = useMemo(() => {
    return visibleBookTransactions.filter(tx => reconciledBookTxIds.includes(tx.id)).length;
  }, [visibleBookTransactions, reconciledBookTxIds]);

  const isAllBooksSelected = visibleBookTransactions.length > 0 && selectedVisibleBooksCount === visibleBookTransactions.length;
  const isSomeBooksSelected = selectedVisibleBooksCount > 0 && selectedVisibleBooksCount < visibleBookTransactions.length;

  const handleToggleSelectAllBooks = () => {
    const visibleIds = visibleBookTransactions.map(tx => tx.id);
    if (visibleIds.length === 0) return;

    let nextIds: string[];
    if (isAllBooksSelected) {
      const visibleSet = new Set(visibleIds);
      nextIds = reconciledBookTxIds.filter(id => !visibleSet.has(id));
      const nextStatement = statementLines.map(l => (l.matchedTransactionId && visibleSet.has(l.matchedTransactionId)) ? { ...l, status: 'pending' as const, matchedTransactionId: undefined } : l);
      setStatementLines(nextStatement);
      setReconciledBookTxIds(nextIds);
      handleAutoSave(nextStatement, nextIds, openingBalance, closingBalance);
      showFeedback('info', `Deseleccionados ${visibleIds.length} movimientos de libros.`);
    } else {
      const nextIdsSet = new Set([...reconciledBookTxIds, ...visibleIds]);
      nextIds = Array.from(nextIdsSet);
      setReconciledBookTxIds(nextIds);
      handleAutoSave(statementLines, nextIds, openingBalance, closingBalance);
      showFeedback('success', `Seleccionados ${visibleIds.length} movimientos de libros.`);
    }
  };

  // 7. Selección Masiva (Seleccionar Todo / Deseleccionar Todo) en Extracto Bancario
  const selectedVisibleStatementCount = useMemo(() => {
    return visibleStatementLines.filter(line => line.status === 'reconciled').length;
  }, [visibleStatementLines]);

  const isAllStatementSelected = visibleStatementLines.length > 0 && selectedVisibleStatementCount === visibleStatementLines.length;
  const isSomeStatementSelected = selectedVisibleStatementCount > 0 && selectedVisibleStatementCount < visibleStatementLines.length;

  const handleToggleSelectAllStatement = () => {
    const visibleIds = visibleStatementLines.map(line => line.id);
    if (visibleIds.length === 0) return;

    const nextStatus: 'reconciled' | 'pending' = isAllStatementSelected ? 'pending' : 'reconciled';
    const visibleSet = new Set(visibleIds);

    const updated = statementLines.map(l => {
      if (visibleSet.has(l.id)) {
        return {
          ...l,
          status: nextStatus,
          matchedTransactionId: nextStatus === 'pending' ? undefined : l.matchedTransactionId
        };
      }
      return l;
    });

    if (isAllStatementSelected) {
      const matchedIdsToUnlink = new Set(
        visibleStatementLines.map(l => l.matchedTransactionId).filter(Boolean) as string[]
      );
      if (matchedIdsToUnlink.size > 0) {
        const nextBookIds = reconciledBookTxIds.filter(id => !matchedIdsToUnlink.has(id));
        setReconciledBookTxIds(nextBookIds);
        setStatementLines(updated);
        handleAutoSave(updated, nextBookIds, openingBalance, closingBalance);
        showFeedback('info', `Deseleccionadas ${visibleIds.length} líneas del extracto.`);
        return;
      }
      showFeedback('info', `Deseleccionadas ${visibleIds.length} líneas del extracto.`);
    } else {
      showFeedback('success', `Seleccionadas ${visibleIds.length} líneas del extracto.`);
    }

    setStatementLines(updated);
    handleAutoSave(updated, reconciledBookTxIds, openingBalance, closingBalance);
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Feedback Toast */}
      {feedbackMessage && (
        <div
          className={`p-3 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-between gap-3 animate-fade-in print:hidden ${
            feedbackMessage.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
              : feedbackMessage.type === 'error'
              ? 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800'
              : 'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedbackMessage.type === 'success' && <CheckCircleIcon className="w-5 h-5 text-emerald-600 shrink-0" />}
            {feedbackMessage.type === 'error' && <XCircleIcon className="w-5 h-5 text-red-600 shrink-0" />}
            {feedbackMessage.type === 'info' && <InformationCircleIcon className="w-5 h-5 text-blue-600 shrink-0" />}
            <span>{feedbackMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
            className="text-gray-400 hover:text-gray-600 text-xs cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Selector de Sub-Pestaña: Conciliador de Período vs Historial de Cuadres */}
      <div className="flex items-center gap-2 print:hidden">
        <button
          type="button"
          onClick={() => setSubTab('reconciler')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            subTab === 'reconciler'
              ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 shadow-2xs'
              : 'bg-white dark:bg-zinc-900 text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-white border border-gray-200/80 dark:border-zinc-800'
          }`}
        >
          <ArrowsRightLeftIcon className="w-4 h-4" />
          <span>Conciliador Activo</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('history')}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            subTab === 'history'
              ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 shadow-2xs'
              : 'bg-white dark:bg-zinc-900 text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-white border border-gray-200/80 dark:border-zinc-800'
          }`}
        >
          <DocumentChartBarIcon className="w-4 h-4 text-[#ED1C24]" />
          <span>Historial de Cuadres</span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-black ${
            subTab === 'history'
              ? 'bg-red-500 text-white'
              : 'bg-gray-100 text-gray-700 dark:bg-zinc-800 dark:text-zinc-300'
          }`}>
            {settlementsHistory.length}
          </span>
        </button>
      </div>

      {subTab === 'history' ? (
        <ReconciliationHistoryView
          settlements={settlementsHistory}
          bankAccounts={bankAccounts}
          onViewReport={handleViewHistoricalReport}
          onLoadInReconciler={handleLoadInReconciler}
          onDeleteSettlement={handleDeleteHistoricalSettlement}
          onPrintSettlement={handlePrintHistoricalSettlement}
          onGoToReconciler={() => setSubTab('reconciler')}
        />
      ) : !selectedAccount ? (
        <div className="p-12 text-center bg-white dark:bg-zinc-900 rounded-2xl border border-gray-200/80 dark:border-zinc-800 text-gray-500">
          <BuildingLibraryIcon className="w-8 h-8 text-gray-400 mx-auto animate-pulse mb-2" />
          <p className="text-sm font-bold text-gray-700 dark:text-zinc-300">Cargando cuentas bancarias...</p>
        </div>
      ) : (
        <>
          {/* 1. Barra Superior de Control y Configuración */}
          <div className="bg-white dark:bg-zinc-900 border border-gray-200/80 dark:border-zinc-800 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4 print:hidden">
            {/* Cabecera Principal y Acciones */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-3.5 border-b border-gray-100 dark:border-zinc-800/80">
              
              {/* Info y Estado */}
              <div className="flex items-start sm:items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-50 dark:bg-red-950/40 text-[#ED1C24] flex items-center justify-center shrink-0 shadow-2xs">
                  <ArrowsRightLeftIcon className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-base sm:text-lg font-black text-gray-900 dark:text-white">
                      Conciliación Bancaria
                    </h2>
                    {summary.isBalanced ? (
                      <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        <CheckCircleIcon className="w-3.5 h-3.5" />
                        Cuadrado
                      </span>
                    ) : (statementLines.length === 0 && closingBalance === 0) ? (
                      <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        <InformationCircleIcon className="w-3.5 h-3.5" />
                        Pendiente Extracto
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full font-bold bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300">
                        <XCircleIcon className="w-3.5 h-3.5" />
                        Diferencia: RD$ {Math.abs(summary.difference).toLocaleString('es-DO', { minimumFractionDigits: 2 })}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 dark:text-zinc-400 mt-0.5 font-medium">
                    {selectedAccount.bankName} • <span className="font-semibold text-gray-800 dark:text-zinc-200">{formattedPeriodName}</span>
                  </p>
                </div>
              </div>

              {/* Botones de Acción Agrupados y Claros */}
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                />

                {/* Botón Destacado 1: Auto-Conciliar */}
                <button
                  type="button"
                  onClick={handleRunAutoMatch}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-[#ED1C24] hover:bg-red-700 active:scale-[0.98] text-white rounded-xl text-xs font-black transition-all cursor-pointer shadow-sm"
                  title="Conciliar automáticamente movimientos coincidentes y ver reporte de resultados"
                >
                  <ArrowsRightLeftIcon className="w-4 h-4" />
                  <span>Auto-Conciliar</span>
                </button>

                {/* Botón Destacado 2: Subir Extracto */}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploading}
                  className="inline-flex items-center gap-2 px-3.5 py-2 bg-gray-900 hover:bg-gray-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-900 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-2xs"
                  title="Subir archivo Excel o CSV del extracto de tu banco"
                >
                  <ArrowUpTrayIcon className={`w-4 h-4 ${isUploading ? 'animate-bounce' : ''}`} />
                  <span>{isUploading ? 'Subiendo...' : 'Subir Extracto'}</span>
                </button>

                {/* Botón Destacado 3: Guardar Cuadre */}
                <button
                  type="button"
                  onClick={() => handleSaveToHistory()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-2xs"
                  title="Guardar este cuadre de conciliación en el historial"
                >
                  <BookmarkSquareIcon className="w-4 h-4" />
                  <span>Guardar Cuadre</span>
                </button>

                {/* Separador */}
                <div className="h-5 w-[1px] bg-gray-200 dark:bg-zinc-800 mx-0.5 hidden sm:block" />

                {/* Herramientas Secundarias */}
                <button
                  type="button"
                  onClick={handleOpenManualLineModal}
                  className="inline-flex items-center gap-1.5 px-2.5 py-2 bg-gray-100 hover:bg-gray-200/80 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-gray-700 dark:text-zinc-200 rounded-xl text-xs font-semibold transition-all cursor-pointer border border-gray-200/60 dark:border-zinc-700"
                  title="Agregar renglón manual al extracto"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                  <span>Manual</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveSettlementReport(null);
                    setIsReportModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-2 bg-gray-100 hover:bg-gray-200/80 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-gray-700 dark:text-zinc-200 rounded-xl text-xs font-semibold transition-all cursor-pointer border border-gray-200/60 dark:border-zinc-700"
                  title="Ver reporte detallado de resultados y cuadre actual"
                >
                  <DocumentChartBarIcon className="w-3.5 h-3.5 text-[#ED1C24]" />
                  <span className="hidden sm:inline">Reporte</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSaveAndAdvanceToNextMonth()}
                  className="inline-flex items-center gap-1 px-2.5 py-2 bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/40 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 rounded-xl text-xs font-bold transition-all cursor-pointer border border-blue-200 dark:border-blue-800"
                  title="Guardar este mes y avanzar al siguiente en secuencia"
                >
                  <span className="hidden md:inline">Siguiente Mes</span>
                  <ArrowRightIcon className="w-3.5 h-3.5" />
                </button>

                {/* Acciones de Iconos */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleExportExcel}
                    className="p-2 text-gray-500 hover:text-emerald-600 hover:bg-gray-100 dark:hover:bg-zinc-800 rounded-xl transition-colors cursor-pointer"
                    title="Exportar a Excel"
                  >
                    <ArrowDownTrayIcon className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={handlePrintLiveFromToolbar}
                    className="p-2 text-gray-500 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-zinc-800 rounded-xl transition-colors cursor-pointer"
                    title="Imprimir Acta"
                  >
                    <PrinterIcon className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={handleClearReconciliation}
                    className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-xl transition-colors cursor-pointer"
                    title="Reiniciar conciliación"
                  >
                    <TrashIcon className="w-4 h-4" />
                  </button>
                </div>

              </div>
            </div>

            {/* Parámetros de Selección y Saldos: Claros y Espaciosos */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 pt-1 text-xs">
              
              {/* 1. Selector de Cuenta Bancaria (lg:col-span-3 xl:col-span-3) */}
              <div className="lg:col-span-3 xl:col-span-3 bg-gray-50/80 dark:bg-zinc-800/40 p-3 rounded-xl border border-gray-200/70 dark:border-zinc-800">
                <label className="text-[11px] font-bold text-gray-600 dark:text-zinc-400 flex items-center gap-1.5 mb-1.5 uppercase tracking-wide">
                  <BuildingLibraryIcon className="w-3.5 h-3.5 text-red-500" />
                  <span>1. Cuenta Bancaria</span>
                </label>
                <select
                  value={selectedAccountId}
                  onChange={(e) => setSelectedAccountId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-gray-900 dark:text-white font-bold focus:border-red-500 outline-none text-xs shadow-2xs cursor-pointer"
                >
                  {bankAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.bankName} - {acc.accountNumber} ({acc.currency})
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. Selector de Período / Mes y Año (lg:col-span-3 xl:col-span-3) */}
              <div className="lg:col-span-3 xl:col-span-3 bg-gray-50/80 dark:bg-zinc-800/40 p-3 rounded-xl border border-gray-200/70 dark:border-zinc-800">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-bold text-gray-600 dark:text-zinc-400 flex items-center gap-1.5 uppercase tracking-wide">
                    <CalendarDaysIcon className="w-3.5 h-3.5 text-blue-500" />
                    <span>2. Mes y Año</span>
                  </label>
                  <button
                    type="button"
                    onClick={handleGoToCurrentMonth}
                    className="text-[10px] text-blue-600 dark:text-blue-400 font-bold hover:underline cursor-pointer"
                    title="Ir al mes actual de hoy"
                  >
                    Hoy
                  </button>
                </div>
                
                {/* Controles intuitivos de selección de Mes y Año */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPeriod(getPreviousPeriod(period))}
                    className="p-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-gray-100 dark:hover:bg-zinc-800 text-gray-700 dark:text-zinc-200 transition-colors cursor-pointer shadow-2xs shrink-0"
                    title="Mes anterior"
                  >
                    <ChevronLeftIcon className="w-4 h-4" />
                  </button>

                  {/* Selector directo de Mes */}
                  <select
                    value={currentMonth}
                    onChange={(e) => handleMonthChange(e.target.value)}
                    className="flex-1 px-2 py-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-gray-900 dark:text-white font-bold focus:border-red-500 outline-none text-xs shadow-2xs cursor-pointer min-w-0"
                  >
                    {MONTHS.map(m => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>

                  {/* Selector directo de Año */}
                  <select
                    value={currentYear}
                    onChange={(e) => handleYearChange(e.target.value)}
                    className="w-[64px] px-1 py-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-gray-900 dark:text-white font-bold focus:border-red-500 outline-none text-xs text-center shadow-2xs cursor-pointer shrink-0"
                  >
                    {availableYears.map(y => (
                      <option key={y} value={y.toString()}>
                        {y}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => setPeriod(getNextPeriod(period))}
                    className="p-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-gray-100 dark:hover:bg-zinc-800 text-gray-700 dark:text-zinc-200 transition-colors cursor-pointer shadow-2xs shrink-0"
                    title="Mes siguiente"
                  >
                    <ChevronRightIcon className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* 3. Saldo Inicial del Extracto (lg:col-span-3 xl:col-span-3) */}
              <div className="lg:col-span-3 xl:col-span-3 bg-gray-50/80 dark:bg-zinc-800/40 p-3 rounded-xl border border-gray-200/70 dark:border-zinc-800">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-bold text-gray-600 dark:text-zinc-400 uppercase tracking-wide whitespace-nowrap">
                    3. Saldo Inicial
                  </label>
                  {previousMonthClosingBalance !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpeningBalance(previousMonthClosingBalance);
                        handleAutoSave(statementLines, reconciledBookTxIds, previousMonthClosingBalance, closingBalance);
                        showFeedback('info', `Saldo inicial actualizado desde cierre de ${getPreviousPeriod(period)}.`);
                      }}
                      className="text-[9px] text-emerald-600 dark:text-emerald-400 font-bold hover:underline cursor-pointer truncate max-w-[90px]"
                      title={`Copiar cierre anterior: RD$ ${previousMonthClosingBalance.toLocaleString('es-DO')}`}
                    >
                      ✓ Mes ant.
                    </button>
                  )}
                </div>
                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-[11px] font-mono font-bold">RD$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={openingBalance || ''}
                    placeholder="0.00"
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      setOpeningBalance(val);
                      handleAutoSave(statementLines, reconciledBookTxIds, val, closingBalance);
                    }}
                    className="w-full pl-9 pr-2.5 py-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-gray-900 dark:text-white font-mono font-bold text-xs focus:border-red-500 outline-none shadow-2xs"
                  />
                </div>
              </div>

              {/* 4. Balance de Corte de la Conciliación (lg:col-span-3 xl:col-span-3) */}
              <div className="lg:col-span-3 xl:col-span-3 bg-gray-50/80 dark:bg-zinc-800/40 p-3 rounded-xl border border-gray-200/70 dark:border-zinc-800">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-bold text-gray-600 dark:text-zinc-400 uppercase tracking-wide whitespace-nowrap" title="Balance de corte del extracto bancario">
                    4. Balance de Corte
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const calculated = Math.round((openingBalance + summary.statementTotalCredits - summary.statementTotalDebits) * 100) / 100;
                        const nextBal = statementLines.length > 0 ? calculated : Math.round(summary.bookCalculatedBalance * 100) / 100;
                        setClosingBalance(nextBal);
                        handleAutoSave(statementLines, reconciledBookTxIds, openingBalance, nextBal);
                        showFeedback('info', `Balance de corte actualizado a RD$ ${nextBal.toLocaleString('es-DO', { minimumFractionDigits: 2 })}.`);
                      }}
                      className="text-[9px] text-blue-600 dark:text-blue-400 font-bold hover:underline cursor-pointer whitespace-nowrap"
                      title="Calcular balance de corte automáticamente según movimientos conciliados"
                    >
                      ⚡ Auto
                    </button>
                    {closingBalance !== 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setClosingBalance(0);
                          handleAutoSave(statementLines, reconciledBookTxIds, openingBalance, 0);
                        }}
                        className="text-[9px] text-gray-400 hover:text-red-500 font-bold cursor-pointer"
                        title="Limpiar balance"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-[11px] font-mono font-bold">RD$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={closingBalance !== 0 && closingBalance != null ? Number(closingBalance.toFixed(2)) : ''}
                    placeholder="0.00"
                    onChange={(e) => {
                      const val = e.target.value === '' ? 0 : Math.round((parseFloat(e.target.value) || 0) * 100) / 100;
                      setClosingBalance(val);
                      handleAutoSave(statementLines, reconciledBookTxIds, openingBalance, val);
                    }}
                    className="w-full pl-9 pr-2.5 py-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-gray-900 dark:text-white font-mono font-bold text-xs focus:border-red-500 outline-none shadow-2xs"
                  />
                </div>
                {suggestedClosingBalance !== 0 && closingBalance !== suggestedClosingBalance && (
                  <button
                    type="button"
                    onClick={() => {
                      setClosingBalance(suggestedClosingBalance);
                      handleAutoSave(statementLines, reconciledBookTxIds, openingBalance, suggestedClosingBalance);
                      showFeedback('success', `Balance de corte fijado a RD$ ${suggestedClosingBalance.toLocaleString('es-DO', { minimumFractionDigits: 2 })}`);
                    }}
                    className="mt-1.5 w-full text-[10px] text-blue-600 dark:text-blue-400 font-bold hover:underline flex items-center justify-between px-2 py-1 rounded-md bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/50 cursor-pointer transition-colors"
                    title="Aplicar balance de corte calculado automáticamente"
                  >
                    <span>Corte: RD$ {suggestedClosingBalance.toLocaleString('es-DO', { minimumFractionDigits: 2 })}</span>
                    <span className="text-emerald-600 dark:text-emerald-400 font-black">✓ Aplicar</span>
                  </button>
                )}
              </div>

            </div>

            {/* Barra Inferior de Opciones Contables */}
            <div className="flex items-center justify-between flex-wrap gap-2 pt-2 border-t border-gray-100 dark:border-zinc-800/80 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={excludeBankTax}
                  onChange={(e) => {
                    const nextVal = e.target.checked;
                    setExcludeBankTax(nextVal);
                    if (nextVal) {
                      const cleaned = statementLines.filter(l => !isBankTaxOrFeeLine(l.concept, l.id));
                      setStatementLines(cleaned);
                      handleAutoSave(cleaned, reconciledBookTxIds, openingBalance, closingBalance);
                      showFeedback('info', 'Impuesto bancario (0.15% y cargos) excluido.');
                    } else {
                      showFeedback('info', 'Modo con impuesto bancario activado.');
                    }
                  }}
                  className="w-4 h-4 rounded text-red-600 focus:ring-red-500 border-gray-300 dark:border-zinc-700 dark:bg-zinc-800 cursor-pointer"
                />
                <span className="font-semibold text-gray-700 dark:text-zinc-300">
                  Excluir automáticamente 0.15% (Ley 288-04) y comisiones bancarias del extracto
                </span>
              </label>

              <span className="text-[11px] text-gray-400 dark:text-zinc-500">
                Período activo: <span className="font-mono font-bold text-gray-600 dark:text-zinc-400">{period}</span>
              </span>
            </div>

          </div>

      {/* 2. Tarjetas de Cuadre Financiero (KPIs Claros y Sencillos) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 print:hidden">
        {/* Saldo Libros */}
        <div className="p-4 bg-white dark:bg-zinc-900 rounded-2xl border border-gray-200/80 dark:border-zinc-800 shadow-2xs">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-gray-500 dark:text-zinc-400 uppercase tracking-wider">
              Saldo en Libros
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 font-bold">
              {periodBookTransactions.length} txs
            </span>
          </div>
          <p className="text-lg sm:text-xl font-black font-mono text-gray-900 dark:text-white">
            RD$ {summary.bookCalculatedBalance.toLocaleString('es-DO', { minimumFractionDigits: 2 })}
          </p>
          <p className="text-[11px] text-gray-400 dark:text-zinc-500 mt-1">
            Sistema Brianna Heavy
          </p>
        </div>

        {/* Saldo Extracto / Balance de Corte */}
        <div className="p-4 bg-white dark:bg-zinc-900 rounded-2xl border border-gray-200/80 dark:border-zinc-800 shadow-2xs">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-gray-500 dark:text-zinc-400 uppercase tracking-wider">
              Balance de Corte (Banco)
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 font-bold">
              {statementLines.length} filas
            </span>
          </div>
          <p className="text-lg sm:text-xl font-black font-mono text-gray-900 dark:text-white">
            RD$ {summary.statementClosingBalance.toLocaleString('es-DO', { minimumFractionDigits: 2 })}
          </p>
          <p className="text-[11px] text-gray-400 dark:text-zinc-500 mt-1">
            Balance de corte de la conciliación
          </p>
        </div>

        {/* En Tránsito */}
        <div className="p-4 bg-white dark:bg-zinc-900 rounded-2xl border border-gray-200/80 dark:border-zinc-800 shadow-2xs">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-gray-500 dark:text-zinc-400 uppercase tracking-wider">
              Partidas en Tránsito
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 font-bold">
              {periodBookTransactions.length - reconciledBookTxIds.length} pend.
            </span>
          </div>
          <p className="text-lg sm:text-xl font-black font-mono text-amber-600 dark:text-amber-400">
            RD$ {(summary.unreconciledBookIncome - summary.unreconciledBookExpense).toLocaleString('es-DO', { minimumFractionDigits: 2 })}
          </p>
          <p className="text-[11px] text-gray-400 dark:text-zinc-500 mt-1">
            En libros, no en banco
          </p>
        </div>

        {/* Estado / Cuadre */}
        <div className={`p-4 rounded-2xl border shadow-2xs transition-all ${
          summary.isBalanced
            ? 'bg-emerald-50/50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800'
            : (statementLines.length === 0 && closingBalance === 0)
              ? 'bg-amber-50/50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800'
              : 'bg-red-50/50 dark:bg-red-950/30 border-red-300 dark:border-red-800'
        }`}>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-gray-500 dark:text-zinc-400 uppercase tracking-wider">
              Estado de Cuadre
            </span>
            <span className={`text-[10px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider ${
              summary.isBalanced 
                ? 'bg-emerald-200 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100' 
                : (statementLines.length === 0 && closingBalance === 0)
                  ? 'bg-amber-200 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
                  : 'bg-red-200 text-red-900 dark:bg-red-900 dark:text-red-100'
            }`}>
              {summary.isBalanced 
                ? '✓ Cuadrado' 
                : (statementLines.length === 0 && closingBalance === 0)
                  ? 'Pendiente'
                  : 'Descuadre'
              }
            </span>
          </div>
          <p className={`text-lg sm:text-xl font-black font-mono ${
            summary.isBalanced 
              ? 'text-emerald-700 dark:text-emerald-400' 
              : (statementLines.length === 0 && closingBalance === 0)
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-red-700 dark:text-red-400'
          }`}>
            {summary.isBalanced 
              ? 'RD$ 0.00' 
              : (statementLines.length === 0 && closingBalance === 0)
                ? 'Sin Conciliar'
                : `RD$ ${summary.difference.toLocaleString('es-DO', { minimumFractionDigits: 2 })}`
            }
          </p>
          <p className="text-[11px] text-gray-500 dark:text-zinc-400 mt-1">
            {summary.isBalanced 
              ? 'Libros y banco coinciden' 
              : (statementLines.length === 0 && closingBalance === 0)
                ? 'Falta extracto del banco'
                : 'Diferencia a conciliar'}
          </p>
        </div>
      </div>

      {/* 3. Panel Comparativo de Dos Columnas: Libros vs Extracto Bancario */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 sm:gap-4 print:hidden">
        {/* COLUMNA IZQUIERDA: MOVIMIENTOS EN LIBROS (BRIANNA HEAVY) */}
        <div className="bg-white dark:bg-zinc-900 border border-gray-200/80 dark:border-zinc-800 rounded-2xl p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-500"></span>
              <h3 className="text-xs font-bold text-gray-900 dark:text-white uppercase tracking-wider">
                Registros en Libros
              </h3>
              <span className="text-[10px] font-mono font-medium text-gray-400">
                ({visibleBookTransactions.length})
              </span>
            </div>

            {/* Filtro: Todos / En Tránsito / Conciliados */}
            <div className="flex bg-gray-100 dark:bg-zinc-800 p-0.5 rounded-lg text-[10px] font-medium">
              {(['all', 'pending', 'reconciled'] as const).map(f => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilterBooks(f)}
                  className={`px-2 py-0.5 rounded-md transition-all cursor-pointer ${
                    filterBooks === f
                      ? 'bg-white dark:bg-zinc-900 text-gray-900 dark:text-white shadow-2xs font-bold'
                      : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  {f === 'all' ? 'Todos' : f === 'pending' ? 'En Tránsito' : 'Conciliados'}
                </button>
              ))}
            </div>
          </div>

          {/* Buscador Rápido en Libros */}
          <div className="relative">
            <MagnifyingGlassIcon className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Buscar en libros por concepto, ref o monto..."
              value={searchBooks}
              onChange={(e) => setSearchBooks(e.target.value)}
              className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-gray-200 dark:border-zinc-800 bg-gray-50/70 dark:bg-zinc-800/40 text-gray-900 dark:text-white placeholder:text-gray-400 text-xs outline-none focus:border-blue-500"
            />
            {searchBooks && (
              <button
                type="button"
                onClick={() => setSearchBooks('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xs cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>

          {/* Control opcional para incluir/excluir movimientos arrastrados de meses anteriores */}
          {priorCarryoverCount > 0 && (
            <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border border-amber-200/70 dark:border-amber-900/40 bg-amber-50/50 dark:bg-amber-950/20 text-[11px] cursor-pointer select-none">
              <div className="flex items-center gap-2 min-w-0">
                <input
                  type="checkbox"
                  checked={includePriorCarryover}
                  onChange={(e) => setIncludePriorCarryover(e.target.checked)}
                  className="rounded border-amber-400 text-amber-600 focus:ring-amber-500 cursor-pointer"
                />
                <span className="font-semibold text-amber-900 dark:text-amber-300 truncate">
                  Incluir {priorCarryoverCount} mov. arrastrados de meses anteriores
                </span>
              </div>
              <span className="text-[10px] font-bold text-amber-700 dark:text-amber-400 shrink-0">
                {includePriorCarryover ? 'Activos' : 'Ocultos'}
              </span>
            </label>
          )}

          {/* Opción Seleccionar Todo en Libros y Botón para Subir a Conciliación */}
          {visibleBookTransactions.length > 0 && (
            <div className="flex flex-col gap-1.5 p-2 bg-blue-50/60 dark:bg-blue-950/25 border border-blue-100 dark:border-blue-900/40 rounded-xl text-xs select-none">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={handleToggleSelectAllBooks}
                  className="flex items-center gap-2 text-gray-800 dark:text-gray-200 hover:text-blue-600 dark:hover:text-blue-400 font-semibold cursor-pointer transition-colors"
                  title={isAllBooksSelected ? 'Deseleccionar todos los movimientos visibles' : 'Seleccionar todos los movimientos visibles'}
                >
                  <div className={`w-4 h-4 rounded-md flex items-center justify-center border transition-all shrink-0 ${
                    isAllBooksSelected
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : isSomeBooksSelected
                      ? 'bg-blue-100 border-blue-400 text-blue-600 dark:bg-blue-900/50 dark:border-blue-500'
                      : 'border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-900'
                  }`}>
                    {isAllBooksSelected && <CheckIcon className="w-3 h-3 stroke-[3]" />}
                    {!isAllBooksSelected && isSomeBooksSelected && (
                      <span className="w-1.5 h-1.5 rounded-xs bg-blue-600 dark:bg-blue-400" />
                    )}
                  </div>
                  <span>
                    {isAllBooksSelected ? 'Deseleccionar todo' : 'Seleccionar todo'}
                  </span>
                  <span className="text-[10px] text-gray-400 dark:text-zinc-500 font-mono font-normal">
                    ({selectedVisibleBooksCount} de {visibleBookTransactions.length})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleSelectAllBooks}
                  className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {isAllBooksSelected ? 'Desmarcar todos' : 'Marcar todos'}
                </button>
              </div>

              {/* Botón para Subir los movimientos seleccionados al Extracto Bancario */}
              <div className="pt-1.5 border-t border-blue-200/50 dark:border-blue-900/30 flex items-center justify-between gap-2">
                <span className="text-[10px] text-gray-500 dark:text-zinc-400">
                  {selectedVisibleBooksCount > 0 
                    ? `${selectedVisibleBooksCount} seleccionado(s) para conciliar` 
                    : 'Subir todos los movimientos a la conciliación'}
                </span>
                <button
                  type="button"
                  onClick={handleCopySelectedBooksToStatement}
                  className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white rounded-lg text-xs font-bold transition-all cursor-pointer shadow-2xs"
                  title="Subir los movimientos seleccionados directamente al extracto bancario para conciliar"
                >
                  <ArrowUpTrayIcon className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Subir a la Conciliación</span>
                </button>
              </div>
            </div>
          )}

          {/* Lista de Libros */}
          <div className="max-h-[520px] overflow-y-auto space-y-1.5 pr-1 divide-y divide-gray-100 dark:divide-zinc-800/60">
            {visibleBookTransactions.length === 0 ? (
              <div className="p-8 text-center text-gray-400 text-xs">
                No hay movimientos registrados para este período.
              </div>
            ) : (
              visibleBookTransactions.map(tx => {
                const isReconciled = reconciledBookTxIds.includes(tx.id);
                const isIncome = tx.type === 'Ingreso';

                return (
                  <div
                    key={tx.id}
                    onClick={() => handleToggleBookTx(tx.id)}
                    className={`pt-2 pb-2 px-2 rounded-xl transition-all cursor-pointer flex items-center justify-between gap-3 ${
                      isReconciled
                        ? 'bg-emerald-50/30 dark:bg-emerald-950/20'
                        : 'hover:bg-gray-50/80 dark:hover:bg-zinc-800/40'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className={`w-4 h-4 rounded-md flex items-center justify-center border transition-all shrink-0 ${
                        isReconciled
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'border-gray-300 dark:border-zinc-700'
                      }`}>
                        {isReconciled && <CheckIcon className="w-3 h-3 stroke-[3]" />}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="font-semibold text-xs text-gray-900 dark:text-white truncate">
                            {tx.concept}
                          </p>
                          {tx.date && tx.date.slice(0, 7) < period && (
                            <span className="text-[9px] px-1.5 py-0.2 rounded font-bold bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60" title={`Partida en tránsito arrastrada del mes ${tx.date.slice(0, 7)}`}>
                              Arrastrado ({tx.date.slice(0, 7)})
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px] text-gray-400 mt-0.5">
                          <span>{tx.date ? formatDisplayDate(tx.date) : ''}</span>
                          {tx.reference && (
                            <>
                              <span>•</span>
                              <span className="font-mono truncate max-w-[120px]">Ref: {tx.reference}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <p className={`font-bold font-mono text-xs ${
                        isIncome ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-900 dark:text-white'
                      }`}>
                        {isIncome ? '+' : '-'}RD$ {Number(tx.amount).toLocaleString('es-DO', { minimumFractionDigits: 2 })}
                      </p>
                      <span className={`text-[9.5px] font-medium ${
                        isReconciled ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-500'
                      }`}>
                        {isReconciled ? 'Conciliado' : 'En tránsito'}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* COLUMNA DERECHA: EXTRACTO DEL BANCO (IMPORTADO / MANUAL) */}
        <div className="bg-white dark:bg-zinc-900 border border-gray-200/80 dark:border-zinc-800 rounded-2xl p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-purple-500"></span>
              <h3 className="text-xs font-bold text-gray-900 dark:text-white uppercase tracking-wider">
                Extracto Bancario
              </h3>
              <span className="text-[10px] font-mono font-medium text-gray-400">
                ({visibleStatementLines.length})
              </span>
            </div>

            {/* Filtro: Todos / No Registrados / Conciliados */}
            <div className="flex bg-gray-100 dark:bg-zinc-800 p-0.5 rounded-lg text-[10px] font-medium">
              {(['all', 'pending', 'reconciled'] as const).map(f => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilterStatement(f)}
                  className={`px-2 py-0.5 rounded-md transition-all cursor-pointer ${
                    filterStatement === f
                      ? 'bg-white dark:bg-zinc-900 text-gray-900 dark:text-white shadow-2xs font-bold'
                      : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  {f === 'all' ? 'Todos' : f === 'pending' ? 'No Registrados' : 'Conciliados'}
                </button>
              ))}
            </div>
          </div>

          {/* Buscador Rápido en Extracto */}
          <div className="relative">
            <MagnifyingGlassIcon className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Buscar en extracto bancario..."
              value={searchStatement}
              onChange={(e) => setSearchStatement(e.target.value)}
              className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-gray-200 dark:border-zinc-800 bg-gray-50/70 dark:bg-zinc-800/40 text-gray-900 dark:text-white placeholder:text-gray-400 text-xs outline-none focus:border-purple-500"
            />
            {searchStatement && (
              <button
                type="button"
                onClick={() => setSearchStatement('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xs cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>

          {/* Opción Seleccionar Todo en Extracto */}
          {visibleStatementLines.length > 0 && (
            <div className="flex items-center justify-between px-2.5 py-1.5 bg-purple-50/60 dark:bg-purple-950/25 border border-purple-100 dark:border-purple-900/40 rounded-xl text-xs select-none">
              <button
                type="button"
                onClick={handleToggleSelectAllStatement}
                className="flex items-center gap-2 text-gray-800 dark:text-gray-200 hover:text-purple-600 dark:hover:text-purple-400 font-semibold cursor-pointer transition-colors"
                title={isAllStatementSelected ? 'Deseleccionar todas las líneas visibles' : 'Seleccionar todas las líneas visibles'}
              >
                <div className={`w-4 h-4 rounded-md flex items-center justify-center border transition-all shrink-0 ${
                  isAllStatementSelected
                    ? 'bg-purple-600 border-purple-600 text-white'
                    : isSomeStatementSelected
                    ? 'bg-purple-100 border-purple-400 text-purple-600 dark:bg-purple-900/50 dark:border-purple-500'
                    : 'border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-900'
                }`}>
                  {isAllStatementSelected && <CheckIcon className="w-3 h-3 stroke-[3]" />}
                  {!isAllStatementSelected && isSomeStatementSelected && (
                    <span className="w-1.5 h-1.5 rounded-xs bg-purple-600 dark:bg-purple-400" />
                  )}
                </div>
                <span>
                  {isAllStatementSelected ? 'Deseleccionar todo' : 'Seleccionar todo'}
                </span>
                <span className="text-[10px] text-gray-400 dark:text-zinc-500 font-mono font-normal">
                  ({selectedVisibleStatementCount} de {visibleStatementLines.length})
                </span>
              </button>

              <button
                type="button"
                onClick={handleToggleSelectAllStatement}
                className="text-[11px] font-bold text-purple-600 dark:text-purple-400 hover:underline cursor-pointer"
              >
                {isAllStatementSelected ? 'Desmarcar todos' : 'Marcar todos'}
              </button>
            </div>
          )}

          {/* Lista de Extracto */}
          <div className="max-h-[520px] overflow-y-auto space-y-1.5 pr-1 divide-y divide-gray-100 dark:divide-zinc-800/60">
            {visibleStatementLines.length === 0 ? (
              <div className="py-10 px-4 text-center text-xs space-y-3 bg-gray-50/40 dark:bg-zinc-800/20 rounded-xl border border-dashed border-gray-200 dark:border-zinc-800">
                <div className="w-10 h-10 rounded-full bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 flex items-center justify-center mx-auto">
                  <BuildingLibraryIcon className="w-5 h-5" />
                </div>
                <div>
                  <p className="font-bold text-gray-800 dark:text-zinc-200">
                    No hay extracto bancario cargado para {formattedPeriodName}
                  </p>
                  <p className="text-gray-400 dark:text-zinc-500 text-[11px] mt-0.5">
                    Sube el archivo oficial descargado de tu banco (Excel o CSV de Banco Popular, Banreservas o BHD) o ingresa líneas reales manualmente.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl font-bold transition-all cursor-pointer shadow-2xs text-xs"
                  >
                    <ArrowUpTrayIcon className="w-3.5 h-3.5" />
                    <span>Subir Extracto Bancario (Excel / CSV)</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleCopySelectedBooksToStatement}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold transition-all cursor-pointer shadow-2xs text-xs"
                  >
                    <ArrowUpTrayIcon className="w-3.5 h-3.5 stroke-[2.5]" />
                    <span>Subir desde Movimientos ({periodBookTransactions.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenManualLineModal}
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-gray-700 dark:text-zinc-200 rounded-xl font-bold transition-all cursor-pointer text-xs border border-gray-200/80 dark:border-zinc-700"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    <span>+ Agregar Línea Manual</span>
                  </button>
                </div>
                <div>
                  <a
                    href="/Extracto_Banco_Popular_Octubre_2026.xlsx"
                    download="Extracto_Banco_Popular_Octubre_2026.xlsx"
                    className="text-[11px] text-gray-400 hover:text-purple-600 transition-colors inline-flex items-center gap-1"
                  >
                    <span>Descargar plantilla de ejemplo</span>
                  </a>
                </div>
              </div>
            ) : (
              visibleStatementLines.map(line => {
                const isReconciled = line.status === 'reconciled';
                const isIncome = line.type === 'Ingreso';

                return (
                  <div
                    key={line.id}
                    className={`pt-2 pb-2 px-2 rounded-xl transition-all flex items-center justify-between gap-3 ${
                      isReconciled
                        ? 'bg-purple-50/30 dark:bg-purple-950/20'
                        : 'hover:bg-gray-50/80 dark:hover:bg-zinc-800/40'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => handleToggleStatementLine(line.id)}
                        className={`w-4 h-4 rounded-md flex items-center justify-center border transition-all shrink-0 cursor-pointer ${
                          isReconciled
                            ? 'bg-purple-600 border-purple-600 text-white'
                            : 'border-gray-300 dark:border-zinc-700 hover:border-purple-500'
                        }`}
                        title="Marcar / Desmarcar como conciliado"
                      >
                        {isReconciled && <CheckIcon className="w-3 h-3 stroke-[3]" />}
                      </button>

                      <div className="min-w-0">
                        <p className="font-semibold text-xs text-gray-900 dark:text-white truncate">
                          {sanitizeBankText(line.concept)}
                        </p>
                        <div className="flex items-center gap-1.5 text-[10px] text-gray-400 mt-0.5">
                          <span>{formatDisplayDate(line.date)}</span>
                          {line.reference && (
                            <>
                              <span>•</span>
                              <span className="font-mono truncate max-w-[120px]">Ref: {sanitizeBankText(line.reference)}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right">
                        <p className={`font-bold font-mono text-xs ${
                          isIncome ? 'text-purple-600 dark:text-purple-400' : 'text-gray-900 dark:text-white'
                        }`}>
                          {isIncome ? '+' : '-'}RD$ {line.amount.toLocaleString('es-DO', { minimumFractionDigits: 2 })}
                        </p>
                        <span className={`text-[9.5px] font-medium ${
                          isReconciled ? 'text-purple-600 dark:text-purple-400' : 'text-rose-500'
                        }`}>
                          {isReconciled ? 'Conciliado' : 'No registrado'}
                        </span>
                      </div>

                      {!isReconciled && (
                        <button
                          type="button"
                          onClick={() => handleRegisterStatementLineInBooks(line)}
                          className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-[10px] font-bold shadow-2xs transition-all cursor-pointer whitespace-nowrap"
                          title="Registrar en libros"
                        >
                          + Libros
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleDeleteStatementLine(line.id)}
                        className="p-1 text-gray-300 hover:text-red-500 transition-colors cursor-pointer"
                        title="Eliminar del extracto"
                      >
                        <TrashIcon className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* 4. MODAL PARA AGREGAR RENGLÓN MANUAL AL EXTRACTO */}
      {isManualLineModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fade-in print:hidden">
          <div className="bg-white dark:bg-zinc-900 border border-gray-200 dark:border-zinc-800 rounded-2xl p-5 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100 dark:border-zinc-800">
              <h3 className="font-black text-sm text-gray-900 dark:text-white flex items-center gap-2">
                <PlusIcon className="w-4 h-4 text-[#ED1C24]" />
                <span>Agregar Renglón al Extracto Bancario</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsManualLineModalOpen(false)}
                className="text-gray-400 hover:text-gray-600 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAddManualLine} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase text-gray-400 dark:text-zinc-500">
                    Tipo de Movimiento
                  </label>
                  <select
                    value={manualLineType}
                    onChange={(e) => setManualLineType(e.target.value as any)}
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-gray-200 dark:border-zinc-800 bg-gray-50 dark:bg-zinc-800 text-gray-900 dark:text-white outline-none"
                  >
                    <option value="Egreso">Débito / Cargo (-)</option>
                    <option value="Ingreso">Crédito / Abono (+)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase text-gray-400 dark:text-zinc-500">
                    Fecha del Banco
                  </label>
                  <input
                    type="date"
                    value={manualLineDate}
                    onChange={(e) => setManualLineDate(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-gray-200 dark:border-zinc-800 bg-gray-50 dark:bg-zinc-800 text-gray-900 dark:text-white outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-gray-400 dark:text-zinc-500">
                  Concepto / Detalle Bancario
                </label>
                <input
                  type="text"
                  placeholder="Ej. Comisión Manejo Cuenta / Retención 0.15% / Depósito"
                  value={manualLineConcept}
                  onChange={(e) => setManualLineConcept(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-gray-200 dark:border-zinc-800 bg-gray-50 dark:bg-zinc-800 text-gray-900 dark:text-white outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase text-gray-400 dark:text-zinc-500">
                    Referencia Bancaria
                  </label>
                  <input
                    type="text"
                    placeholder="Ej. REF-98302"
                    value={manualLineRef}
                    onChange={(e) => setManualLineRef(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-gray-200 dark:border-zinc-800 bg-gray-50 dark:bg-zinc-800 text-gray-900 dark:text-white outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black uppercase text-gray-400 dark:text-zinc-500">
                    Monto (RD$)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder="0.00"
                    value={manualLineAmount}
                    onChange={(e) => setManualLineAmount(e.target.value)}
                    required
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-gray-200 dark:border-zinc-800 bg-gray-50 dark:bg-zinc-800 text-gray-900 dark:text-white outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsManualLineModalOpen(false)}
                  className="px-4 py-2 bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 rounded-xl text-xs font-bold hover:bg-gray-200 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#ED1C24] hover:bg-red-700 text-white rounded-xl text-xs font-black cursor-pointer shadow-xs"
                >
                  Agregar Renglón
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
        </>
      )}

      {/* Modal de Reporte de Resultados de Conciliación */}
      <ReconciliationReportModal
        isOpen={isReportModalOpen}
        onClose={() => {
          setIsReportModalOpen(false);
          setActiveSettlementReport(null);
        }}
        accountName={activeSettlementReport ? activeSettlementReport.bankAccountName : (selectedAccount?.bankName || 'Cuenta Bancaria')}
        accountNumber={activeSettlementReport ? activeSettlementReport.bankAccountNumber : (selectedAccount?.accountNumber || '')}
        currency={activeSettlementReport ? (activeSettlementReport.currency || 'DOP') : (selectedAccount?.currency || 'DOP')}
        period={activeSettlementReport ? activeSettlementReport.period : period}
        summary={activeSettlementReport ? activeSettlementReport.summary : summary}
        bookTransactions={activeSettlementReport ? (activeSettlementReport.bookTransactionsSnapshot || []) : periodBookTransactions}
        statementLines={activeSettlementReport ? (activeSettlementReport.statementLinesSnapshot || []) : statementLines}
        reconciledBookTxIds={activeSettlementReport ? (activeSettlementReport.reconciledBookTxIds || []) : reconciledBookTxIds}
        isHistorical={!!activeSettlementReport}
        historicalDate={activeSettlementReport ? activeSettlementReport.createdAt : undefined}
        historicalSettlementNumber={activeSettlementReport ? activeSettlementReport.settlementNumber : undefined}
        historicalCreatedBy={activeSettlementReport ? activeSettlementReport.createdBy : undefined}
        existingNotes={activeSettlementReport ? activeSettlementReport.notes : ''}
        onSaveToHistory={!activeSettlementReport ? handleSaveToHistory : undefined}
        onSaveAndAdvanceToNextMonth={!activeSettlementReport ? handleSaveAndAdvanceToNextMonth : undefined}
        onExportExcel={handleExportExcel}
        onPrint={handlePrint}
      />

      {/* 5. ACTA OFICIAL DE CONCILIACIÓN BANCARIA (VISIBLE ÚNICAMENTE AL IMPRIMIR) */}
      <div className="hidden print:block printable-reconciliation-acta font-sans text-black space-y-5">
        {/* Cabecera Corporativa */}
        <div className="flex items-start justify-between border-b-2 border-black pb-3">
          <div className="flex items-center gap-3">
            <img src={logo} alt="Brianna Heavy Equipment" className="h-12 w-auto" />
            <div>
              <h1 className="text-lg font-black uppercase tracking-tight leading-tight">BRIANNA HEAVY EQUIPMENT S.R.L.</h1>
              <p className="text-[10.5px] font-semibold text-gray-700">RNC: 132-91036-2 • Autopista Duarte KM 8#17 Sector La Penda, La Vega, Dom. Rep.</p>
              <p className="text-xs font-black uppercase mt-0.5 tracking-wide">Acta de Conciliación Bancaria Mensual</p>
            </div>
          </div>
          <div className="text-right text-[11px] leading-snug">
            <p><span className="font-bold">Fecha de Emisión:</span> {printData.createdAt ? new Date(printData.createdAt).toLocaleDateString('es-DO') : new Date().toLocaleDateString('es-DO')}</p>
            <p><span className="font-bold">Período Auditado:</span> {printData.period}</p>
            {printData.settlementNumber && (
              <p><span className="font-bold">No. de Cuadre:</span> {printData.settlementNumber}</p>
            )}
            <p className="mt-1">
              <span className={`inline-block px-2 py-0.5 text-[10px] font-black uppercase border rounded ${
                printData.summary.isBalanced
                  ? 'border-emerald-700 text-emerald-900 bg-emerald-50'
                  : 'border-red-700 text-red-900 bg-red-50'
              }`}>
                {printData.summary.isBalanced ? 'Estado: Cuadrado' : 'Estado: Con Descuadre'}
              </span>
            </p>
          </div>
        </div>

        {/* Datos de la Cuenta y Resumen de Conteos */}
        <div className="grid grid-cols-2 gap-4 p-3 bg-gray-100 border border-gray-300 rounded text-[11px] leading-snug">
          <div className="space-y-0.5">
            <p><span className="font-bold">Entidad Bancaria:</span> {printData.bankAccountName}</p>
            <p><span className="font-bold">Número de Cuenta:</span> {printData.bankAccountNumber}</p>
            <p><span className="font-bold">Mov. Extracto Bancario:</span> {printData.statementLines.length} ({printData.reconciledStmtCount} conciliados • {printData.pendingStatementLines.length} pendientes)</p>
          </div>
          <div className="space-y-0.5">
            <p><span className="font-bold">Moneda:</span> {printData.currency}</p>
            <p><span className="font-bold">Titular:</span> {printData.holderName}</p>
            <p><span className="font-bold">Mov. Libros del Sistema:</span> {printData.bookTransactions.length} ({printData.reconciledBookCount} conciliados • {printData.pendingBookTxs.length} en tránsito)</p>
          </div>
        </div>

        {/* Sección 1: Tabla Cuadre Contable */}
        <div className="space-y-1.5 avoid-break">
          <h2 className="text-xs font-black uppercase border-b border-black pb-1 tracking-wide">
            1. Resumen y Estado de Cuadre
          </h2>
          <table className="w-full text-[11px] border border-gray-400">
            <tbody>
              <tr className="border-b border-gray-300">
                <td className="px-2.5 py-1.5 font-bold">Saldo Inicial según Extracto Bancario:</td>
                <td className="px-2.5 py-1.5 text-right font-mono font-black">{printData.formatMoney(printData.summary.statementOpeningBalance)}</td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="px-2.5 py-1.5 font-medium text-gray-800">(+) Total Créditos / Ingresos en Extracto ({printData.statementLines.filter(l => l.type === 'Ingreso').length}):</td>
                <td className="px-2.5 py-1.5 text-right font-mono font-bold">+{printData.formatMoney(printData.stmtTotalCredits)}</td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="px-2.5 py-1.5 font-medium text-gray-800">(-) Total Débitos / Egresos en Extracto ({printData.statementLines.filter(l => l.type === 'Egreso').length}):</td>
                <td className="px-2.5 py-1.5 text-right font-mono font-bold">-{printData.formatMoney(printData.stmtTotalDebits)}</td>
              </tr>
              <tr className="border-b border-gray-300 bg-gray-50">
                <td className="px-2.5 py-1.5 font-black">Balance de Corte según Extracto del Banco:</td>
                <td className="px-2.5 py-1.5 text-right font-mono font-black">{printData.formatMoney(printData.summary.statementClosingBalance)}</td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="px-2.5 py-1.5 font-bold">(+) Depósitos en Tránsito (Registrados en libros, no en banco):</td>
                <td className="px-2.5 py-1.5 text-right font-mono font-black">{printData.formatMoney(printData.summary.unreconciledBookIncome)}</td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="px-2.5 py-1.5 font-bold">(-) Pagos / Cheques en Tránsito (Registrados en libros, no cobrados):</td>
                <td className="px-2.5 py-1.5 text-right font-mono font-black">{printData.formatMoney(printData.summary.unreconciledBookExpense)}</td>
              </tr>
              <tr className="border-b border-gray-300 bg-gray-50">
                <td className="px-2.5 py-1.5 font-black">(=) Saldo Ajustado Contable:</td>
                <td className="px-2.5 py-1.5 text-right font-mono font-black">{printData.formatMoney(printData.summary.adjustedBookBalance)}</td>
              </tr>
              <tr className="border-b border-gray-300 bg-gray-50">
                <td className="px-2.5 py-1.5 font-black">Saldo según Libros del Sistema:</td>
                <td className="px-2.5 py-1.5 text-right font-mono font-black">{printData.formatMoney(printData.summary.bookCalculatedBalance)}</td>
              </tr>
              <tr className="border-t-2 border-black font-black bg-gray-100">
                <td className="px-2.5 py-2 uppercase">Diferencia de Conciliación:</td>
                <td className="px-2.5 py-2 text-right font-mono">
                  {printData.formatMoney(printData.summary.difference)}
                  {printData.summary.isBalanced ? ' (CUADRADO)' : ''}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Sección 2: Partidas en Tránsito / Pendientes (solo si existen) */}
        {(printData.pendingBookTxs.length > 0 || printData.pendingStatementLines.length > 0) && (
          <div className="space-y-3">
            <h2 className="text-xs font-black uppercase border-b border-black pb-1 tracking-wide">
              2. Partidas en Tránsito y Movimientos Pendientes ({printData.pendingBookTxs.length + printData.pendingStatementLines.length})
            </h2>

            {printData.pendingBookTxs.length > 0 && (
              <div className="space-y-1">
                <h3 className="text-[10.5px] font-bold uppercase text-gray-800">
                  En Libros no reflejados en Banco — En Tránsito ({printData.pendingBookTxs.length})
                </h3>
                <table className="w-full text-[10px] border border-gray-400">
                  <thead className="bg-gray-100 border-b border-gray-400 uppercase text-[9.5px]">
                    <tr>
                      <th className="px-2 py-1 text-left w-20">Fecha</th>
                      <th className="px-2 py-1 text-left">Concepto / Detalle</th>
                      <th className="px-2 py-1 text-left w-28">Referencia</th>
                      <th className="px-2 py-1 text-center w-16">Tipo</th>
                      <th className="px-2 py-1 text-right w-28">Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {printData.pendingBookTxs.map((tx) => (
                      <tr key={tx.id} className="border-b border-gray-200">
                        <td className="px-2 py-1 font-mono whitespace-nowrap">{formatDisplayDate(tx.date) || '—'}</td>
                        <td className="px-2 py-1 font-medium">{sanitizeBankText(tx.concept)}</td>
                        <td className="px-2 py-1 font-mono">{tx.reference ? sanitizeBankText(tx.reference) : '—'}</td>
                        <td className="px-2 py-1 text-center font-bold">{tx.type}</td>
                        <td className="px-2 py-1 text-right font-mono font-bold whitespace-nowrap">
                          {tx.type === 'Egreso' ? '-' : '+'}{printData.formatMoney(Number(tx.amount || 0))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {printData.pendingStatementLines.length > 0 && (
              <div className="space-y-1">
                <h3 className="text-[10.5px] font-bold uppercase text-gray-800">
                  En Extracto Bancario no registrados en Libros ({printData.pendingStatementLines.length})
                </h3>
                <table className="w-full text-[10px] border border-gray-400">
                  <thead className="bg-gray-100 border-b border-gray-400 uppercase text-[9.5px]">
                    <tr>
                      <th className="px-2 py-1 text-left w-20">Fecha</th>
                      <th className="px-2 py-1 text-left">Concepto / Descripción Bancaria</th>
                      <th className="px-2 py-1 text-left w-28">Referencia</th>
                      <th className="px-2 py-1 text-center w-16">Tipo</th>
                      <th className="px-2 py-1 text-right w-28">Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {printData.pendingStatementLines.map((line) => (
                      <tr key={line.id} className="border-b border-gray-200">
                        <td className="px-2 py-1 font-mono whitespace-nowrap">{formatDisplayDate(line.date) || '—'}</td>
                        <td className="px-2 py-1 font-medium">{sanitizeBankText(line.concept)}</td>
                        <td className="px-2 py-1 font-mono">{line.reference ? sanitizeBankText(line.reference) : '—'}</td>
                        <td className="px-2 py-1 text-center font-bold">{line.type}</td>
                        <td className="px-2 py-1 text-right font-mono font-bold whitespace-nowrap">
                          {line.type === 'Egreso' ? '-' : '+'}{printData.formatMoney(Number(line.amount || 0))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Sección 3: Detalle Completo de Movimientos del Extracto Bancario */}
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between border-b border-black pb-1">
            <h2 className="text-xs font-black uppercase tracking-wide">
              {printData.pendingBookTxs.length > 0 || printData.pendingStatementLines.length > 0 ? '3.' : '2.'} Detalle de Movimientos del Extracto Bancario
            </h2>
            <span className="text-[10px] font-bold text-gray-700">
              {printData.statementLines.length} movimientos
            </span>
          </div>

          {printData.statementLines.length === 0 ? (
            <p className="text-[10.5px] text-gray-600 italic border border-gray-300 p-2.5 rounded">
              No se cargaron movimientos en el extracto bancario para este período.
            </p>
          ) : (
            <table className="w-full text-[10px] border border-gray-400">
              <thead className="bg-gray-100 border-b border-gray-400 uppercase text-[9.5px]">
                <tr>
                  <th className="px-1.5 py-1.5 text-center w-7 border-r border-gray-300">#</th>
                  <th className="px-2 py-1.5 text-left w-20 border-r border-gray-300">Fecha</th>
                  <th className="px-2 py-1.5 text-left border-r border-gray-300">Concepto / Descripción</th>
                  <th className="px-2 py-1.5 text-left w-24 border-r border-gray-300">Referencia</th>
                  <th className="px-1.5 py-1.5 text-center w-20 border-r border-gray-300">Estado</th>
                  <th className="px-2 py-1.5 text-right w-24 border-r border-gray-300">Débito (-)</th>
                  <th className="px-2 py-1.5 text-right w-24">Crédito (+)</th>
                </tr>
              </thead>
              <tbody>
                {printData.statementLines.map((line, idx) => (
                  <tr key={line.id} className={`border-b border-gray-200 ${idx % 2 === 1 ? 'bg-gray-50/60' : ''}`}>
                    <td className="px-1.5 py-1 text-center font-mono text-gray-600 border-r border-gray-200">{idx + 1}</td>
                    <td className="px-2 py-1 font-mono whitespace-nowrap border-r border-gray-200">{formatDisplayDate(line.date) || '—'}</td>
                    <td className="px-2 py-1 font-medium border-r border-gray-200 break-words">{sanitizeBankText(line.concept)}</td>
                    <td className="px-2 py-1 font-mono text-[9.5px] border-r border-gray-200 break-all">{line.reference ? sanitizeBankText(line.reference) : '—'}</td>
                    <td className="px-1.5 py-1 text-center text-[9.5px] font-bold border-r border-gray-200">
                      {line.status === 'reconciled' ? 'Conciliado' : 'Pendiente'}
                    </td>
                    <td className="px-2 py-1 text-right font-mono whitespace-nowrap border-r border-gray-200">
                      {line.type === 'Egreso' ? printData.formatMoney(line.amount) : '—'}
                    </td>
                    <td className="px-2 py-1 text-right font-mono whitespace-nowrap">
                      {line.type === 'Ingreso' ? printData.formatMoney(line.amount) : '—'}
                    </td>
                  </tr>
                ))}
                <tr className="border-t-2 border-black bg-gray-100 font-black">
                  <td colSpan={5} className="px-2 py-1.5 text-right uppercase border-r border-gray-300">
                    Totales del Extracto Bancario ({printData.statementLines.length} movs.):
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap border-r border-gray-300">
                    {printData.formatMoney(printData.stmtTotalDebits)}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">
                    {printData.formatMoney(printData.stmtTotalCredits)}
                  </td>
                </tr>
              </tbody>
            </table>
          )}
        </div>

        {/* Sección 4: Detalle Completo de Movimientos en Libros del Sistema */}
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between border-b border-black pb-1">
            <h2 className="text-xs font-black uppercase tracking-wide">
              {printData.pendingBookTxs.length > 0 || printData.pendingStatementLines.length > 0 ? '4.' : '3.'} Detalle de Movimientos en Libros del Sistema
            </h2>
            <span className="text-[10px] font-bold text-gray-700">
              {printData.bookTransactions.length} transacciones
            </span>
          </div>

          {printData.bookTransactions.length === 0 ? (
            <p className="text-[10.5px] text-gray-600 italic border border-gray-300 p-2.5 rounded">
              No se registraron movimientos en libros para esta cuenta y período.
            </p>
          ) : (
            <table className="w-full text-[10px] border border-gray-400">
              <thead className="bg-gray-100 border-b border-gray-400 uppercase text-[9.5px]">
                <tr>
                  <th className="px-1.5 py-1.5 text-center w-7 border-r border-gray-300">#</th>
                  <th className="px-2 py-1.5 text-left w-20 border-r border-gray-300">Fecha</th>
                  <th className="px-2 py-1.5 text-left border-r border-gray-300">Concepto / Detalle</th>
                  <th className="px-2 py-1.5 text-left w-24 border-r border-gray-300">Referencia</th>
                  <th className="px-1.5 py-1.5 text-center w-20 border-r border-gray-300">Estado</th>
                  <th className="px-2 py-1.5 text-right w-24 border-r border-gray-300">Egreso (-)</th>
                  <th className="px-2 py-1.5 text-right w-24">Ingreso (+)</th>
                </tr>
              </thead>
              <tbody>
                {printData.bookTransactions.map((tx, idx) => {
                  const isRec = printData.reconciledBookSet.has(tx.id);
                  return (
                    <tr key={tx.id} className={`border-b border-gray-200 ${idx % 2 === 1 ? 'bg-gray-50/60' : ''}`}>
                      <td className="px-1.5 py-1 text-center font-mono text-gray-600 border-r border-gray-200">{idx + 1}</td>
                      <td className="px-2 py-1 font-mono whitespace-nowrap border-r border-gray-200">{formatDisplayDate(tx.date) || '—'}</td>
                      <td className="px-2 py-1 font-medium border-r border-gray-200 break-words">
                        <span>{sanitizeBankText(tx.concept)}</span>
                        {tx.category && (
                          <span className="block text-[8.5px] text-gray-600">{tx.category}</span>
                        )}
                      </td>
                      <td className="px-2 py-1 font-mono text-[9.5px] border-r border-gray-200 break-all">{tx.reference ? sanitizeBankText(tx.reference) : '—'}</td>
                      <td className="px-1.5 py-1 text-center text-[9.5px] font-bold border-r border-gray-200">
                        {isRec ? 'Conciliado' : 'En Tránsito'}
                      </td>
                      <td className="px-2 py-1 text-right font-mono whitespace-nowrap border-r border-gray-200">
                        {tx.type === 'Egreso' ? printData.formatMoney(Number(tx.amount || 0)) : '—'}
                      </td>
                      <td className="px-2 py-1 text-right font-mono whitespace-nowrap">
                        {tx.type === 'Ingreso' ? printData.formatMoney(Number(tx.amount || 0)) : '—'}
                      </td>
                    </tr>
                  );
                })}
                <tr className="border-t-2 border-black bg-gray-100 font-black">
                  <td colSpan={5} className="px-2 py-1.5 text-right uppercase border-r border-gray-300">
                    Totales en Libros ({printData.bookTransactions.length} txs):
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap border-r border-gray-300">
                    {printData.formatMoney(printData.bookTotalExpense)}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">
                    {printData.formatMoney(printData.bookTotalIncome)}
                  </td>
                </tr>
              </tbody>
            </table>
          )}
        </div>

        {/* Observaciones de Auditoría (si existen) */}
        {printData.notes && (
          <div className="p-2.5 border border-gray-400 rounded bg-gray-50 text-[10.5px] avoid-break">
            <p className="font-black uppercase text-[10px] mb-1">Observaciones de Auditoría:</p>
            <p className="whitespace-pre-wrap text-gray-800">{printData.notes}</p>
          </div>
        )}

        {/* Firmas de Responsabilidad */}
        <div className="grid grid-cols-3 gap-8 pt-14 text-center text-xs avoid-break">
          <div className="border-t border-black pt-2">
            <p className="font-bold">{printData.createdBy}</p>
            <p className="text-[10px] text-gray-600">Elaborado por (Tesorería)</p>
          </div>
          <div className="border-t border-black pt-2">
            <p className="font-bold">Contabilidad General</p>
            <p className="text-[10px] text-gray-600">Revisado por</p>
          </div>
          <div className="border-t border-black pt-2">
            <p className="font-bold">Gerencia Financiera</p>
            <p className="text-[10px] text-gray-600">Aprobado por</p>
          </div>
        </div>
      </div>
    </div>
  );
}
