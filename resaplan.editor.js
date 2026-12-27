// Interactive cell editor (edit mode only).
// - hovering a cell highlights it in blue (see resaplan.css);
// - dragging over several cells of a room column fuses them into a single
//   multi-row cell (same DOM as a server-rendered fused entry), which then
//   becomes directly editable (contenteditable);
// - a "Couleur" color picker plus a Delete button are displayed at the bottom
//   of the selection; while editing, the cell shows the picked color instead of
//   the selection blue;
// - clicking an existing entry selects its whole (possibly multi-row) block and
//   makes it editable; clicking outside the selection commits it;
// - commit semantics: if no text was entered, nothing is committed; if text was
//   entered, the fused cell stays fused with the entered text and the selected
//   color; on delete (Supprimer button or emptied text), the cell is unfused and
//   left without background color;
// - the DOM only reflects the current visual state; what will be committed is
//   tracked solely in the pendingEdits list, and the form fields
//   ("{date}_{room}" and "{date}_{room}_color") are only created when the form
//   is submitted.
//
// DEFAULT_EVENT_COLOR is defined by an inline script in the page before this
// file is loaded.

var pendingEdits = [];      // list of operations to commit on submission
var activeSelection = null; // { cell, colorBtn, wrap, deleted }
var dragCells = null;

function roomColumnCells(room) {
    return $('td.editcell[data-room="' + room + '"]').toArray();
}

// Text of an editable cell, with <br> / </div> (produced by contenteditable
// for Enter) converted back to "\n" line breaks, so they are stored as such in
// the database. (.text() alone would drop <br> tags without any newline.)
function cellText(cell) {
    var html = $(cell).html() || '';
    html = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/div>/gi, '\n');
    return $('<div>').html(html).text();
}

function expandRun(td) {
    // read with attr(): data() caches values and would not see later updates
    var text = $(td).attr('data-text');
    if (text === '' || text === undefined) return [td];
    var color = $(td).attr('data-color');
    var cells = roomColumnCells($(td).attr('data-room'));
    var i = cells.indexOf(td);
    var lo = i, hi = i;
    while (lo > 0 && $(cells[lo-1]).attr('data-text') == text && $(cells[lo-1]).attr('data-color') == color) lo--;
    while (hi < cells.length - 1 && $(cells[hi+1]).attr('data-text') == text && $(cells[hi+1]).attr('data-color') == color) hi++;
    return cells.slice(lo, hi + 1);
}

// Fuse dragged cells into a single rowspan cell, exactly like a fused entry
// rendered by the server: the covered cells are removed from the DOM and the
// first cell carries the rowspan and the merged list of covered hours.
// Returns the single cell to edit.
function fuseCells(cells) {
    if (cells.length <= 1) return cells[0];
    var first = cells[0];
    var dates = [];
    for (var c = 0; c < cells.length; c++) {
        dates = dates.concat(String($(cells[c]).attr('data-dates')).split(','));
        if (c > 0) $(cells[c]).remove();
    }
    $(first).attr('rowspan', cells.length).attr('data-dates', dates.join(','));
    return first;
}

// Column index of a cell in its table, following the HTML table layout
// algorithm (cells are shifted right by rowspans coming from rows above).
function trueColumnIndex(cell) {
    var col = 0, found = false;
    var occupied = {}; // "row,col" -> true
    $(cell).closest('table').find('tr').each(function(r) {
        if (found) return false;
        col = 0;
        $(this).children('td,th').each(function() {
            if (found) return false;
            while (occupied[r + ',' + col]) col++;
            if (this === cell) { found = true; return false; }
            var rs = parseInt($(this).attr('rowspan')) || 1;
            for (var k = 1; k < rs; k++) occupied[(r + k) + ',' + col] = true;
            col++;
        });
    });
    return col;
}

// Split a fused (rowspan > 1) cell back into individual per-hour cells,
// recreating the covered cells in the rows below. The resulting cells have no
// background color. Works the same for JS-fused and server-rendered cells.
function unfuseCell(cell) {
    var $cell = $(cell);
    // no background color after unfuse, even for a single (non-fused) cell
    $cell[0].style.backgroundColor = '';
    $cell.attr('data-text', '').text('');
    var span = parseInt($cell.attr('rowspan')) || 1;
    if (span <= 1) return; // single cell: nothing to split
    var dates = String($cell.attr('data-dates')).split(',');
    var room = $cell.attr('data-room');
    var color = $cell.attr('data-color');
    // True column of the fused cell, computed with the same algorithm the
    // browser uses to lay out tables (rowspans from rows above shift cells
    // right). A plain sibling index is wrong when a rowspan covers part of
    // the cell's own row.
    var colIndex = trueColumnIndex($cell[0]);
    $cell.removeAttr('rowspan');
    $cell.attr('data-dates', dates[0]);
    var $row = $cell.parent('tr');
    for (var i = 1; i < span && i < dates.length; i++) {
        var $tr = $row.nextAll('tr').eq(i - 1);
        if (!$tr.length) break;
        var $td = $('<td class="editcell"></td>')
            .attr('data-dates', dates[i])
            .attr('data-room', room)
            .attr('data-text', '')
            .attr('data-color', color);
        // Insert at the same column index: cells of columns to the left may be
        // absent from this row because a rowspan from a row above covers them,
        // so "after the hour cell" would place the new cell too far left and
        // shift the other cells right.
        var col = 0, inserted = false;
        $tr.children('td').each(function() {
            if (!inserted && col >= colIndex) { $td.insertBefore(this); inserted = true; }
            col += 1;
        });
        if (!inserted) $tr.append($td);
    }
}

// Release after a kept edit: the cell stays fused and keeps the color that is
// to be committed; the DOM attributes are synced so reopening sees the new values.
function releaseEdited(sel, text, color) {
    $(sel.cell).attr('data-color', color).attr('data-text', text);
    sel.cell.style.backgroundColor = color;
    $(sel.cell).removeAttr('contenteditable').removeClass('sel');
    sel.wrap.remove();
    activeSelection = null;
}

// Release after a deletion or an empty edit: unfuse the cell (even a single
// one) and leave it without background color.
function releaseDeleted(sel) {
    $(sel.cell).removeAttr('contenteditable').removeClass('sel');
    unfuseCell(sel.cell);
    sel.wrap.remove();
    activeSelection = null;
}

// Record the current selection as an operation to commit, then release the cell.
// If no text was entered (and Delete was not used), nothing is committed.
function commitSelection() {
    if (!activeSelection) return;
    var sel = activeSelection;
    var cell = sel.cell;
    // an empty text with the Delete button means "delete the entry" (the
    // backend removes rows whose submitted value is empty)
    var text = sel.deleted ? '' : $.trim(cellText(cell));
    var color = sel.colorBtn.val() || DEFAULT_EVENT_COLOR;
    if (sel.deleted || text !== '') {
        // the (possibly fused) cell lists every covered hour in data-dates
        pendingEdits.push({ room: $(cell).attr('data-room'),
                             dates: String($(cell).attr('data-dates')).split(','),
                             text: text, color: color });
    }
    if (sel.deleted || text === '')
        releaseDeleted(sel);  // deleted / nothing entered: unfuse, no background
    else
        releaseEdited(sel, text, color); // edited: stays fused, keeps the color
}

// Make the given cell directly editable and show the "Couleur" color picker
// plus the Delete button at the bottom of the selection.
function openSelection(cell) {
    commitSelection();
    var $cell = $(cell);
    $cell.attr('contenteditable', 'true').addClass('sel');
    // attr(), not data(): data() would return the value cached at first read
    var color = $cell.attr('data-color') || DEFAULT_EVENT_COLOR;
    var btn = $('<input type="color" class="color-btn" />').val(color);
    var label = $('<label class="color-label">Couleur</label>');
    // while editing, the cell shows the picked color instead of the selection
    // blue: inline with !important wins over the .sel stylesheet rule
    cell.style.setProperty('background-color', color, 'important');
    btn.on('input', function() { cell.style.setProperty('background-color', btn.val(), 'important'); });
    var del = $('<button type="button" class="btn btn-danger btn-xs del-btn">Supprimer</button>');
    del.on('click', function() {
        if (!activeSelection) return;
        $(activeSelection.cell).html('').attr('data-text', ''); // clear the entry visually
        activeSelection.deleted = true;
        commitSelection(); // empty text => the entry is deleted on submit
    });
    var wrap = $('<div class="color-btn-wrap"></div>').append(label).append(btn).append(del);
    $('body').append(wrap);
    // the (possibly fused) cell spans the whole selection vertically
    wrap.css({ top: $cell.offset().top + $cell.outerHeight(), left: $cell.offset().left });
    activeSelection = { cell: cell, colorBtn: btn, wrap: wrap, deleted: false };
    $cell.focus();
}

$(document).on('mousedown', 'td.editcell', function(e) {
    if (activeSelection && activeSelection.cell == this)
        return; // already editing this cell: just place the caret
    e.preventDefault();
    dragCells = [this];
    $('td.editcell').removeClass('sel');
    $(this).addClass('sel');
});

$(document).on('mouseenter', 'td.editcell', function() {
    if (!dragCells) return;
    if ($(this).attr('data-room') != $(dragCells[0]).attr('data-room')) return;
    var cells = roomColumnCells($(this).attr('data-room'));
    var i0 = cells.indexOf(dragCells[0]);
    var i1 = cells.indexOf(this);
    if (i0 < 0 || i1 < 0) return;
    var lo = Math.min(i0, i1), hi = Math.max(i0, i1);
    dragCells = cells.slice(lo, hi + 1);
    $('td.editcell').removeClass('sel');
    $(dragCells).addClass('sel');
});

$(document).on('mouseup', function() {
    if (!dragCells) return;
    var cells = dragCells;
    dragCells = null;
    if (cells.length == 1 && $(cells[0]).attr('data-text') !== '' && $(cells[0]).attr('data-text') !== undefined) {
        cells = expandRun(cells[0]); // click on an existing entry: edit its whole block
    }
    openSelection(fuseCells(cells)); // dragged cells fuse before becoming editable
});

// Clicking outside the current selection (and outside the button bar) commits it.
$(document).on('mousedown', function(e) {
    if (!activeSelection) return;
    if ($(e.target).closest('td.editcell').length) return;
    if ($(e.target).closest('.color-btn-wrap').length) return;
    commitSelection();
});

// Enter inserts a new line in the cell (default contenteditable behavior);
// the edit is committed by clicking outside the cell or on submit.

$('#modif').on('submit', function() {
    commitSelection();
    for (var e = 0; e < pendingEdits.length; e++) {
        var ed = pendingEdits[e];
        for (var d = 0; d < ed.dates.length; d++) {
            var key = ed.dates[d] + '_' + ed.room;
            $('<input>').attr({ type: 'hidden', name: key, value: ed.text }).appendTo('#modif');
            $('<input>').attr({ type: 'hidden', name: key + '_color', value: ed.color }).appendTo('#modif');
        }
    }
    pendingEdits = [];
});
