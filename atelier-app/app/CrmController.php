<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/** Действия администратора с передачей заказа в RetailCRM. */
class CrmController
{
    /** Неотправленное уходит при ближайшем запуске atelier:crm-sync, не дожидаясь срока. */
    public function retry(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        DB::transaction(function () use ($id) {
            Orders::lock($id);
            DB::table('crm_jobs')->where('order_id', $id)->whereIn('state', ['pending', 'failed'])
                ->update(['state' => 'pending', 'next_at' => now()]);
        });
        return redirect('/atelier/orders/'.$id);
    }

    /** Кто из найденных в CRM — эта клиентка, или завести новую. */
    public function customer(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $customer = (int) $request->validate(['customer' => 'present|nullable|integer|min:1'])['customer'];

        DB::transaction(function () use ($id, $customer) {
            Orders::lock($id);
            $job = DB::table('crm_jobs')->where('order_id', $id)->where('state', 'choice')->first();
            if (!$job) {
                Orders::reject('customer', 'Выбор уже сделан, обновите страницу');
            }
            if ($customer && !in_array($customer, array_column(json_decode($job->candidates, true), 'id'), true)) {
                Orders::reject('customer', 'Такого клиента нет среди найденных');
            }
            if ($customer) {
                DB::table('orders')->where('id', $id)->update(['crm_customer_id' => $customer]);
            }
            DB::table('crm_jobs')->where('id', $job->id)->update([
                'state' => 'pending', 'next_at' => now(), 'candidates' => null, 'new_customer' => !$customer,
            ]);
        });
        return redirect('/atelier/orders/'.$id);
    }
}
